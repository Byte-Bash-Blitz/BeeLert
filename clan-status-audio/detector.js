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

/**
 * Resolves the member and finds which of the 4 configured clan roles they possess.
 *
 * @param {import('discord.js').Guild} guild
 * @param {{ id: string } | string} actor
 * @returns {Promise<{ isUnknown: boolean, member: import('discord.js').GuildMember|null, clanRoles: Object[], primaryClan: Object|null, reason: string }>}
 */
async function resolveActorClanRoles(guild, actor) {
    if (!actor || actor === 'Unknown') {
        return {
            isUnknown: true,
            member: null,
            clanRoles: [],
            primaryClan: null,
            reason: 'Actor could not be reliably determined'
        };
    }

    const actorId = typeof actor === 'string' ? actor : actor.id;
    if (!actorId) {
        return {
            isUnknown: true,
            member: null,
            clanRoles: [],
            primaryClan: null,
            reason: 'Invalid actor ID'
        };
    }

    if (!guild || !guild.members) {
        return {
            isUnknown: false,
            member: null,
            clanRoles: [],
            primaryClan: null,
            reason: 'Guild members unavailable'
        };
    }

    try {
        let member = guild.members.cache ? guild.members.cache.get(actorId) : null;
        if (!member && typeof guild.members.fetch === 'function') {
            member = await guild.members.fetch(actorId).catch(() => null);
        }

        if (!member) {
            return {
                isUnknown: false,
                member: null,
                clanRoles: [],
                primaryClan: null,
                reason: 'Actor not found in server members'
            };
        }

        const clanRoles = [];
        for (const clan of Object.values(config.CLANS)) {
            const hasRole = member.roles?.cache
                ? member.roles.cache.has(clan.roleId)
                : (Array.isArray(member.roles) ? member.roles.includes(clan.roleId) : false);

            if (hasRole) {
                clanRoles.push(clan);
            }
        }

        return {
            isUnknown: false,
            member,
            clanRoles,
            primaryClan: clanRoles.length > 0 ? clanRoles[0] : null,
            reason: clanRoles.length > 0
                ? `Actor has configured clan role(s): ${clanRoles.map(c => c.name).join(', ')}`
                : 'Actor has no configured clan role'
        };
    } catch (err) {
        return {
            isUnknown: false,
            member: null,
            clanRoles: [],
            primaryClan: null,
            reason: `Error inspecting roles: ${err.message}`
        };
    }
}

/**
 * Check if the actor has the specific required clan role.
 * Backward compatible wrapper.
 */
async function checkActorClanRole(guild, actor, requiredRoleId) {
    const res = await resolveActorClanRoles(guild, actor);
    if (res.isUnknown) {
        return {
            authorized: false,
            isUnknown: true,
            member: null,
            reason: res.reason
        };
    }

    if (!res.member) {
        return {
            authorized: false,
            isUnknown: false,
            member: null,
            reason: res.reason
        };
    }

    const hasRole = res.clanRoles.some(c => c.roleId === requiredRoleId);
    return {
        authorized: hasRole,
        isUnknown: false,
        member: res.member,
        primaryClan: res.primaryClan,
        clanRoles: res.clanRoles,
        reason: hasRole ? 'Actor has matching clan role' : 'Actor lacks matching clan role'
    };
}

module.exports = {
    resolveActor,
    resolveActorClanRoles,
    checkActorClanRole
};
