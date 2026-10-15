const { EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const config = require('./config');

/**
 * Format emojis list for display in embed.
 * @param {string[]} list
 * @returns {string}
 */
function formatEmojiList(list) {
    if (!list || list.length === 0) return 'None';
    return list.join(' ');
}

/**
 * Dispatches an audit embed to the configured text channel (1555597926510887012).
 *
 * @param {import('discord.js').Client} client
 * @param {Object} details
 * @param {Object} details.statusClan - Clan where status changed
 * @param {Object|null} details.actorClan - Detected clan role the actor actually has
 * @param {Object|null} details.destinationClan - Selected destination clan whose VC was joined
 * @param {Object} details.diff - Status difference details
 * @param {{ id: string, tag: string, mention: string } | 'Unknown'} details.actor - Verified actor
 * @param {{ authorized: boolean, isUnknown: boolean, reason: string }} details.roleCheck - Role check result
 * @param {{ played: boolean, skipped: boolean, playedFiles?: string[], error?: string, reason?: string, durationMs?: number, disconnected?: boolean }} details.audioResult - Audio playback outcome
 * @param {number} [details.timestamp]
 * @returns {Promise<import('discord.js').Message|null>}
 */
async function logClanStatusAudioEvent(client, details) {
    const {
        statusClan,
        actorClan,
        destinationClan,
        diff,
        actor,
        roleCheck,
        audioResult,
        timestamp = Date.now()
    } = details;

    if (!client) {
        console.warn('⚠️ [Clan Status Audio Logger] Client not provided.');
        return null;
    }

    try {
        let channel = client.channels?.cache ? client.channels.cache.get(config.LOG_CHANNEL_ID) : null;
        if (!channel && typeof client.channels?.fetch === 'function') {
            channel = await client.channels.fetch(config.LOG_CHANNEL_ID).catch(() => null);
        }

        if (!channel) {
            console.warn(`⚠️ [Clan Status Audio Logger] Log channel ${config.LOG_CHANNEL_ID} not found.`);
            return null;
        }

        const channelGuildId = channel.guildId || channel.guild?.id;
        if (channelGuildId && channelGuildId !== config.LOG_SERVER_ID) {
            console.error(`❌ [Clan Status Audio Logger] Security Alert: Log channel ${config.LOG_CHANNEL_ID} is in guild ${channelGuildId}, expected server ${config.LOG_SERVER_ID}! Aborting.`);
            return null;
        }

        const botMember = channel.guild?.members?.me || (typeof channel.guild?.members?.fetchMe === 'function' ? await channel.guild.members.fetchMe().catch(() => null) : null);
        if (botMember && typeof channel.permissionsFor === 'function') {
            const perms = channel.permissionsFor(botMember);
            if (perms) {
                if (!perms.has(PermissionFlagsBits.ViewChannel) || !perms.has(PermissionFlagsBits.SendMessages)) {
                    console.error(`❌ [Clan Status Audio Logger] Missing VIEW_CHANNEL or SEND_MESSAGES in log channel ${config.LOG_CHANNEL_ID}`);
                    return null;
                }
                if (!perms.has(PermissionFlagsBits.EmbedLinks)) {
                    console.error(`❌ [Clan Status Audio Logger] Missing EMBED_LINKS in log channel ${config.LOG_CHANNEL_ID}`);
                    return null;
                }
            }
        }

        // Determine embed color and status badge
        let color = 0x57F287; // Green: Authorized
        let titleBadge = '✅ AUTHORIZED CHANGE';
        let roleCheckSummary = `✅ **Authorized** — Has matching ${statusClan.name} clan role`;

        if (roleCheck.isUnknown) {
            color = 0xFEE75C; // Yellow: Unknown
            titleBadge = '❓ UNVERIFIED ACTOR';
            roleCheckSummary = '❓ **Unknown Actor** — Logged without playing audio';
        } else if (!roleCheck.authorized) {
            color = 0xED4245; // Red: Unauthorized
            titleBadge = '🚨 UNAUTHORIZED STATUS CHANGE';
            if (actorClan) {
                roleCheckSummary = `⚠️ **Unauthorized** — Belongs to **${actorClan.name}**, lacks **${statusClan.name}** role`;
            } else {
                roleCheckSummary = `⚠️ **Unauthorized** — Has no configured clan role`;
            }
        }

        // Actor string
        let actorDisplay = 'Unknown';
        if (actor && actor !== 'Unknown' && actor.mention) {
            actorDisplay = `${actor.mention} (${actor.tag || actor.id})`;
        } else if (actor && actor !== 'Unknown' && actor.id) {
            actorDisplay = `<@${actor.id}> (\`${actor.id}\`)`;
        }

        // Detected clan role string
        let detectedRoleDisplay = '*None (No configured clan role)*';
        if (actorClan) {
            detectedRoleDisplay = `<@&${actorClan.roleId}> (**${actorClan.name}**)`;
        } else if (roleCheck.isUnknown) {
            detectedRoleDisplay = '*Unknown (Could not identify actor)*';
        }

        // Destination VC display
        let destinationDisplay = '*None (Audio skipped)*';
        if (destinationClan) {
            destinationDisplay = `<#${destinationClan.voiceChannelId}> (**${destinationClan.name} VC:** \`${destinationClan.voiceChannelId}\`)`;
        }

        // Audio outcome string
        let audioSummary = '';
        if (audioResult.played) {
            const fileList = (audioResult.playedFiles && audioResult.playedFiles.length > 0)
                ? audioResult.playedFiles.map((f, i) => `${i + 1}. \`${f}\` ✅`).join('\n')
                : 'All 3 files played completely';
            const durationSec = audioResult.durationMs ? (audioResult.durationMs / 1000).toFixed(1) : '9.6';
            const disconnectStatus = audioResult.disconnected ? '✅ Bot disconnected cleanly' : '⚠️ Disconnected';

            audioSummary = `🔊 **Sequential Meme Audio Triggered** in ${destinationDisplay}\n${fileList}\n⏱️ **Duration:** ${durationSec}s\n🔌 **Disconnect Status:** ${disconnectStatus}`;
        } else if (audioResult.skipped) {
            audioSummary = `⏭️ **Audio Skipped** (${audioResult.reason || 'Authorized'})`;
        } else if (audioResult.error) {
            const playedPart = audioResult.playedFiles?.length > 0
                ? `\nPlayed before failure: ${audioResult.playedFiles.map(f => `\`${f}\``).join(', ')}`
                : '';
            audioSummary = `❌ **Audio Playback Failed**: ${audioResult.error}${playedPart}\n🔌 **Disconnect Status:** ${audioResult.disconnected ? 'Cleanly disconnected after error' : 'Closed'}`;
        } else {
            audioSummary = `ℹ️ ${audioResult.reason || 'No audio played'}`;
        }

        const unixSec = Math.floor(timestamp / 1000);
        const embed = new EmbedBuilder()
            .setTitle(`🔊 Clan Voice Status Event: ${statusClan.name}`)
            .setDescription(`A voice channel status change was detected in **${statusClan.name}** clan voice channel.\n**Status:** ${titleBadge}`)
            .setColor(color)
            .addFields(
                {
                    name: '🏰 Status-Change Clan & Voice Channel',
                    value: `**Clan:** ${statusClan.name}\n**Channel:** <#${statusClan.voiceChannelId}> (\`${statusClan.voiceChannelId}\`)\n**Required Role:** <@&${statusClan.roleId}> (\`${statusClan.roleId}\`)`,
                    inline: false
                },
                {
                    name: '👤 Identified Actor & Detected Clan Role',
                    value: `**User:** ${actorDisplay}\n**Detected Clan Role:** ${detectedRoleDisplay}\n**Role Check:** ${roleCheckSummary}`,
                    inline: false
                },
                {
                    name: '🎯 Selected Destination Voice Channel',
                    value: destinationDisplay,
                    inline: false
                },
                {
                    name: '🎵 Audio Alert Outcome',
                    value: audioSummary,
                    inline: false
                },
                {
                    name: '📝 Status Transition',
                    value: `**Old:** ${diff.oldStatus ? `\`${diff.oldStatus}\`` : '*None (Empty)*'}\n**New:** ${diff.newStatus ? `\`${diff.newStatus}\`` : '*None (Cleared)*'}\n**Action:** \`${diff.action}\``,
                    inline: false
                }
            );

        if (diff.emojis && (diff.emojis.added?.length > 0 || diff.emojis.removed?.length > 0)) {
            embed.addFields({
                name: '😀 Emoji Diff',
                value: `**Added:** ${formatEmojiList(diff.emojis.added)}\n**Removed:** ${formatEmojiList(diff.emojis.removed)}`,
                inline: false
            });
        }

        embed.addFields({
            name: '⏰ Timestamp',
            value: `<t:${unixSec}:F> (<t:${unixSec}:R>)`,
            inline: false
        });

        embed.setFooter({
            text: 'BeeLert Clan Voice Status Audio Alert System',
            iconURL: client.user?.displayAvatarURL ? client.user.displayAvatarURL() : undefined
        });
        embed.setTimestamp(new Date(timestamp));

        const sentMessage = await channel.send({ embeds: [embed] }).catch(err => {
            console.error('❌ [Clan Status Audio Logger] Error sending audit log embed:', err.message);
            return null;
        });

        if (sentMessage) {
            console.log(`📡 [Clan Status Audio Logger] Audit log dispatched for status clan ${statusClan.name} (Destination: ${destinationClan ? destinationClan.name : 'None'}) to ${config.LOG_CHANNEL_ID} (Msg ID: ${sentMessage.id})`);
        }

        return sentMessage;
    } catch (err) {
        console.error('❌ [Clan Status Audio Logger] Unexpected error in logClanStatusAudioEvent:', err);
        return null;
    }
}

module.exports = {
    logClanStatusAudioEvent
};
