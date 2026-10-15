const config = require('./config');
const { diffStatus } = require('./parser');
const { resolveActor } = require('./audit');
const { sendLog } = require('./logger');

/**
 * VoiceChannelStatusTracker
 * Event-driven engine that monitors voice channel status updates,
 * extracts emoji and text diffs, resolves verified actors via audit logs,
 * and safely dispatches rich audit embeds to the configured log channel.
 */
class VoiceChannelStatusTracker {
    constructor(customConfig = null) {
        this.config = customConfig || config;

        // In-memory status cache: channelId -> status string
        this.statusCache = new Map();

        // In-memory deduplication cache
        this.dedupCache = new Set();
    }

    /**
     * Check if a channel is in the monitored channels list.
     * @param {string} channelId
     * @returns {boolean}
     */
    isMonitored(channelId) {
        if (!channelId) return false;
        return this.config.MONITORED_CHANNEL_IDS.has(String(channelId).trim());
    }

    /**
     * Prevent duplicate logs for the same state transition.
     * @param {string} key
     * @returns {boolean}
     */
    isDuplicate(key) {
        if (!key) return false;
        if (this.dedupCache.has(key)) {
            return true;
        }
        this.dedupCache.add(key);
        if (this.dedupCache.size > (this.config.DEDUP_CACHE_LIMIT || 500)) {
            const first = this.dedupCache.values().next().value;
            this.dedupCache.delete(first);
        }
        return false;
    }

    /**
     * Process a voice channel status change.
     * @param {import('discord.js').Client} client
     * @param {string} channelId
     * @param {string|null} newStatus
     * @param {Object} [options]
     * @returns {Promise<Object>}
     */
    async handleStatusChange(client, channelId, newStatus, options = {}) {
        if (!this.config.ENABLED) {
            return { processed: false, reason: 'Service disabled' };
        }

        const cid = String(channelId).trim();
        if (!this.isMonitored(cid)) {
            return { processed: false, reason: 'Channel not monitored', channelId: cid };
        }

        const oldStatus = this.statusCache.has(cid) ? this.statusCache.get(cid) : (options.oldStatus ?? null);
        const diff = diffStatus(oldStatus, newStatus);

        // If status hasn't actually changed, ignore
        if (!diff.hasChanged) {
            return { processed: false, reason: 'No status change detected', channelId: cid };
        }

        // Deduplication guard (channel + old + new + 5-second bucket)
        const timeBucket = Math.floor(Date.now() / 5000);
        const dedupKey = `${cid}:${diff.action}:${diff.oldStatus || ''}->${diff.newStatus || ''}:${timeBucket}`;
        if (this.isDuplicate(dedupKey)) {
            return { processed: false, duplicate: true, reason: 'Duplicate event detected', channelId: cid };
        }

        // Fetch channel and guild metadata for logging and audit logs
        let channelName = 'AURA Voice';
        let guild = null;

        if (client && client.channels && typeof client.channels.fetch === 'function') {
            const channel = await client.channels.fetch(cid).catch(() => null);
            if (channel) {
                channelName = channel.name || channelName;
                guild = channel.guild || null;
            }
        }

        // Resolve actor strictly without guessing
        const timestamp = options.timestamp || Date.now();
        const actor = options.actor !== undefined ? options.actor : await resolveActor(guild, cid, diff.action, timestamp);

        const logPayload = {
            channelId: cid,
            channelName,
            action: diff.action,
            oldStatus: diff.oldStatus,
            newStatus: diff.newStatus,
            emojis: diff.emojis,
            actor,
            timestamp
        };

        // Dispatch audit log embed to destination text channel
        const logResult = await sendLog(client, logPayload);

        // Update in-memory cache with new confirmed status
        this.statusCache.set(cid, diff.newStatus);

        return {
            processed: true,
            channelId: cid,
            diff,
            actor,
            logResult,
            timestamp
        };
    }

    /**
     * Intercept raw gateway packets and route VOICE_CHANNEL_STATUS_UPDATE events.
     * @param {import('discord.js').Client} client
     * @param {Object} packet
     */
    async handleRawPacket(client, packet) {
        if (!packet || typeof packet !== 'object') return;

        // Discord Gateway Event: VOICE_CHANNEL_STATUS_UPDATE
        if (packet.t === 'VOICE_CHANNEL_STATUS_UPDATE' && packet.d) {
            const { id: channelId, status } = packet.d;
            if (channelId && this.isMonitored(channelId)) {
                console.log(`📡 [VC-Status Tracker] VOICE_CHANNEL_STATUS_UPDATE received for channel ${channelId}`);
                await this.handleStatusChange(client, channelId, status, { rawEvent: packet.d });
            }
        }
    }
}

// Default singleton
const defaultTracker = new VoiceChannelStatusTracker();

module.exports = {
    VoiceChannelStatusTracker,
    defaultTracker
};
