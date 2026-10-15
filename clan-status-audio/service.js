const config = require('./config');
const detector = require('./detector');
const player = require('./player');
const logger = require('./logger');
const parser = require('../vc-status-tracker/parser');

class ClanStatusAudioService {
    constructor(customConfig = {}) {
        this.config = { ...config, ...customConfig };
        this.lastChannelStatus = new Map(); // channelId -> { status, timestamp }
    }

    /**
     * Get the current cached status for a clan voice channel.
     * @param {string} channelId
     * @returns {string|null}
     */
    getCurrentStatus(channelId) {
        return this.lastChannelStatus.get(channelId)?.status || null;
    }

    /**
     * Seed or update cached status without triggering audio.
     * @param {string} channelId
     * @param {string|null} status
     */
    seedStatus(channelId, status) {
        this.lastChannelStatus.set(channelId, {
            status: status ? String(status).trim() : null,
            timestamp: Date.now()
        });
    }

    /**
     * Process a raw gateway packet.
     * @param {import('discord.js').Client} client
     * @param {Object} packet
     * @returns {Promise<Object|null>}
     */
    async handleRawPacket(client, packet) {
        if (!packet || packet.t !== 'VOICE_CHANNEL_STATUS_UPDATE' || !packet.d) {
            return null;
        }

        const data = packet.d;
        const channelId = data.id;

        // Strictly check if this channel belongs to any configured clan
        const clan = this.config.CLAN_BY_CHANNEL_ID[channelId];
        if (!clan) {
            return null;
        }

        console.log(`📡 [Clan Status Audio] VOICE_CHANNEL_STATUS_UPDATE received for clan ${clan.name} (VC ${channelId})`);
        return this.handleStatusChange(client, channelId, data.status, Date.now(), data.guild_id);
    }

    /**
     * Core handler for voice channel status change on a clan VC.
     *
     * Rule:
     * - Check if actor has the matching clan role of the VC where status changed.
     * - If YES -> Do nothing.
     * - If NO -> Determine which clan role the person ACTUALLY has, and join THAT clan's VC.
     * - If actor is Unknown or has NO clan role -> Log event without playing audio.
     *
     * @param {import('discord.js').Client} client
     * @param {string} channelId - Voice channel where status changed
     * @param {string|null} newStatusRaw
     * @param {number} [timestamp]
     * @param {string} [guildId]
     * @returns {Promise<Object|null>}
     */
    async handleStatusChange(client, channelId, newStatusRaw, timestamp = Date.now(), guildId) {
        const statusClan = this.config.CLAN_BY_CHANNEL_ID[channelId];
        if (!statusClan) {
            return null;
        }

        const normalizedNewStatus = newStatusRaw ? String(newStatusRaw).trim() : null;
        const cached = this.lastChannelStatus.get(channelId);
        const oldStatus = cached ? cached.status : null;

        // Deduplication: Ignore identical status received within DEDUP_WINDOW_MS
        if (cached && cached.status === normalizedNewStatus) {
            if (timestamp - cached.timestamp < this.config.DEDUP_WINDOW_MS) {
                console.log(`ℹ️ [Clan Status Audio] Duplicate event ignored for clan ${statusClan.name} (VC ${channelId}) within dedup window.`);
                return null;
            }
        }

        // Compute difference
        const diff = parser.diffStatus(oldStatus, normalizedNewStatus);
        if (!diff.hasChanged) {
            console.log(`ℹ️ [Clan Status Audio] No actual status change for clan ${statusClan.name} (VC ${channelId}).`);
            return null;
        }

        // Update local cache
        this.lastChannelStatus.set(channelId, {
            status: normalizedNewStatus,
            timestamp
        });

        // Resolve guild
        const targetGuildId = guildId || this.config.LOG_SERVER_ID;
        let guild = client.guilds?.cache ? client.guilds.cache.get(targetGuildId) : null;
        if (!guild && typeof client.guilds?.fetch === 'function') {
            guild = await client.guilds.fetch(targetGuildId).catch(() => null);
        }

        // Resolve Actor using audit logs (strictly avoiding guessing)
        const actor = guild ? await detector.resolveActor(guild, channelId, diff.action, timestamp) : 'Unknown';

        // Decision Logic variables
        let shouldPlayAudio = false;
        let roleCheck = null;
        let actorClan = null;
        let destinationClan = null;
        let audioReason = '';

        if (actor === 'Unknown') {
            // "If the actor cannot be identified reliably, log the event as Unknown and do not play audio."
            roleCheck = {
                authorized: false,
                isUnknown: true,
                reason: 'Actor could not be reliably identified'
            };
            shouldPlayAudio = false;
            audioReason = 'Unknown actor (logged without playing audio)';
        } else {
            // Identify actor's actual clan role(s)
            const clanRoleResult = await detector.resolveActorClanRoles(guild, actor);
            actorClan = clanRoleResult.primaryClan;

            // Check if actor has the matching clan role of the status-change channel
            const hasStatusClanRole = clanRoleResult.clanRoles.some(c => c.id === statusClan.id);

            if (hasStatusClanRole) {
                // "If they have the matching role, do not play any audio."
                roleCheck = {
                    authorized: true,
                    isUnknown: false,
                    reason: `Actor has matching role for clan ${statusClan.name}`
                };
                shouldPlayAudio = false;
                audioReason = `Authorized clan member (${statusClan.name})`;
            } else {
                // Actor does not have the matching clan role
                if (!actorClan) {
                    // "If the person has no configured clan role, log the event and do not join an arbitrary VC."
                    roleCheck = {
                        authorized: false,
                        isUnknown: false,
                        reason: 'Actor has no configured clan role'
                    };
                    shouldPlayAudio = false;
                    audioReason = 'Actor has no configured clan role (not joining arbitrary VC)';
                } else {
                    // "determine which clan role the person actually has and select that clan's configured VC ID.
                    // Make the bot join that selected clan's VC, even if the person is currently in a different voice channel."
                    destinationClan = actorClan;
                    roleCheck = {
                        authorized: false,
                        isUnknown: false,
                        reason: `Actor belongs to ${actorClan.name}, lacks ${statusClan.name} role`
                    };
                    shouldPlayAudio = true;
                    audioReason = `Unauthorized actor from ${actorClan.name}; destination set to ${actorClan.name} VC`;
                }
            }
        }

        console.log(`🔍 [Clan Status Audio] Status Clan: ${statusClan.name} | Actor: ${typeof actor === 'object' ? actor.tag : actor} | Actor Clan: ${actorClan ? actorClan.name : 'None'} | Destination VC: ${destinationClan ? destinationClan.name : 'None'}`);

        let audioResult = {
            played: false,
            skipped: !shouldPlayAudio,
            reason: audioReason,
            disconnected: false
        };

        if (shouldPlayAudio && destinationClan) {
            // Fetch the destination voice channel (belonging to actor's clan role)
            let destinationVC = client.channels?.cache ? client.channels.cache.get(destinationClan.voiceChannelId) : null;
            if (!destinationVC && typeof client.channels?.fetch === 'function') {
                destinationVC = await client.channels.fetch(destinationClan.voiceChannelId).catch(() => null);
            }

            if (!destinationVC) {
                audioResult = {
                    played: false,
                    skipped: false,
                    error: `Destination voice channel ${destinationClan.voiceChannelId} (${destinationClan.name}) could not be resolved`,
                    reason: 'Destination VC unavailable',
                    disconnected: false
                };
            } else {
                console.log(`🔊 [Clan Status Audio] Joining destination VC ${destinationClan.name} (${destinationClan.voiceChannelId}) to play sequential meme audio...`);
                const sequencePaths = typeof this.config.getMemeAudioSequencePaths === 'function'
                    ? this.config.getMemeAudioSequencePaths()
                    : this.config.MEME_AUDIO_SEQUENCE.map(f => `${this.config.AUDIO_DIR}/${f}`);

                const playOutcome = await player.playAudioSequence(destinationVC, sequencePaths);
                if (playOutcome.success) {
                    audioResult = {
                        played: true,
                        skipped: false,
                        durationMs: playOutcome.durationMs,
                        playedFiles: playOutcome.playedFiles,
                        disconnected: playOutcome.disconnected,
                        reason: `Played ${playOutcome.playedFiles?.length || 3} meme audio files sequentially in ${destinationClan.name} VC (${playOutcome.durationMs}ms)`
                    };
                } else {
                    audioResult = {
                        played: false,
                        skipped: false,
                        error: playOutcome.error,
                        playedFiles: playOutcome.playedFiles,
                        disconnected: playOutcome.disconnected,
                        reason: `Playback failed in ${destinationClan.name} VC: ${playOutcome.error}`
                    };
                }
            }
        }

        // Dispatch audit log embed to configured text channel (1555597926510887012)
        const logMessage = await logger.logClanStatusAudioEvent(client, {
            statusClan,
            actorClan,
            destinationClan,
            diff,
            actor,
            roleCheck,
            audioResult,
            timestamp
        });

        return {
            statusClan,
            actorClan,
            destinationClan,
            diff,
            actor,
            roleCheck,
            audioResult,
            logMessageId: logMessage ? logMessage.id : null,
            timestamp
        };
    }
}

// Singleton default service instance
const defaultService = new ClanStatusAudioService();

module.exports = {
    ClanStatusAudioService,
    defaultService
};
