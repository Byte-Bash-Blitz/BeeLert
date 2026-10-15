const { AuditLogEvent, PermissionFlagsBits } = require('discord.js');
const config = require('./config');

/**
 * Resolves the verified user who changed the voice channel status.
 * Uses Discord Guild Audit Logs when available and strictly avoids guessing.
 *
 * @param {import('discord.js').Guild} guild - The Discord guild
 * @param {string} channelId - The target voice channel ID
 * @param {string} action - 'created' | 'edited' | 'cleared'
 * @param {number} [changeTimestamp] - Timestamp of status change
 * @returns {Promise<{ id: string, tag: string, mention: string } | 'Unknown'>}
 */
async function resolveActor(guild, channelId, action, changeTimestamp = Date.now()) {
    if (!guild || typeof guild.fetchAuditLogs !== 'function') {
        return 'Unknown';
    }

    try {
        // Check if the bot has VIEW_AUDIT_LOG permission in the guild
        const botMember = guild.members.me || (typeof guild.members.fetchMe === 'function' ? await guild.members.fetchMe().catch(() => null) : null);
        if (botMember && typeof botMember.permissions?.has === 'function') {
            if (!botMember.permissions.has(PermissionFlagsBits.ViewAuditLog)) {
                return 'Unknown';
            }
        }

        // Determine relevant audit log event types
        const typesToCheck = [];
        if (action === 'cleared') {
            if (AuditLogEvent.VoiceChannelStatusDelete) typesToCheck.push(AuditLogEvent.VoiceChannelStatusDelete);
            if (AuditLogEvent.VoiceChannelStatusCreate) typesToCheck.push(AuditLogEvent.VoiceChannelStatusCreate);
        } else {
            if (AuditLogEvent.VoiceChannelStatusCreate) typesToCheck.push(AuditLogEvent.VoiceChannelStatusCreate);
            if (AuditLogEvent.VoiceChannelStatusDelete) typesToCheck.push(AuditLogEvent.VoiceChannelStatusDelete);
        }

        for (const logType of typesToCheck) {
            const auditLogs = await guild.fetchAuditLogs({
                type: logType,
                limit: 3
            }).catch(() => null);

            if (!auditLogs || !auditLogs.entries) continue;

            for (const entry of auditLogs.entries.values()) {
                // Must target this specific voice channel
                const isTargetChannel = entry.targetId === channelId || (entry.target && entry.target.id === channelId);
                if (!isTargetChannel) continue;

                // Correlate by time window (within AUDIT_LOG_WINDOW_MS)
                const entryTime = entry.createdTimestamp || (entry.createdAt ? new Date(entry.createdAt).getTime() : 0);
                const timeDiff = Math.abs(changeTimestamp - entryTime);

                if (timeDiff <= config.AUDIT_LOG_WINDOW_MS && entry.executor) {
                    const executor = entry.executor;
                    return {
                        id: executor.id,
                        tag: executor.tag || executor.username || `User ${executor.id}`,
                        mention: `<@${executor.id}>`
                    };
                }
            }
        }
    } catch (err) {
        // Silently catch and fallback to 'Unknown' per strict rule:
        // "Never guess who changed a status. If the responsible user cannot be reliably identified, record Unknown."
    }

    return 'Unknown';
}

module.exports = {
    resolveActor
};
