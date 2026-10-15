const { EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const config = require('./config');

/**
 * Builds a clean, informative Discord Embed for voice channel status changes.
 * @param {Object} data
 * @returns {EmbedBuilder}
 */
function buildStatusEmbed(data) {
    const {
        channelId,
        channelName = 'Voice Channel',
        action, // 'created' | 'edited' | 'cleared'
        oldStatus,
        newStatus,
        emojis,
        actor, // { id, tag, mention } or 'Unknown'
        timestamp = Date.now()
    } = data;

    const unixSeconds = Math.floor(timestamp / 1000);

    let color = 0x5865F2; // Blurple default
    let actionTitle = '🎙️ Voice Channel Status Change';

    if (action === 'created') {
        color = 0x10B981; // Green
        actionTitle = '🟢 Voice Channel Status Set';
    } else if (action === 'edited') {
        color = 0x3B82F6; // Blue
        actionTitle = '✏️ Voice Channel Status Edited';
    } else if (action === 'cleared') {
        color = 0xEF4444; // Red
        actionTitle = '🗑️ Voice Channel Status Cleared';
    }

    const embed = new EmbedBuilder()
        .setColor(color)
        .setTitle(actionTitle)
        .setTimestamp(new Date(timestamp))
        .setFooter({ text: `BeeLert Status Tracking • Channel ID: ${channelId}` });

    // 1. Channel & Verified Actor
    const actorText = (actor && typeof actor === 'object' && actor.mention)
        ? `${actor.mention} (\`${actor.tag}\`)`
        : '`Unknown` *(Could not be verified via audit logs)*';

    embed.addFields(
        {
            name: 'Voice Channel',
            value: `<#${channelId}> (\`${channelName}\`)`,
            inline: true
        },
        {
            name: 'Verified Actor',
            value: actorText,
            inline: true
        },
        {
            name: 'Time of Change',
            value: `<t:${unixSeconds}:F> (<t:${unixSeconds}:R>)`,
            inline: false
        }
    );

    // 2. Previous Status & New Status
    embed.addFields(
        {
            name: 'Previous Status',
            value: oldStatus ? `\`\`\`\n${oldStatus}\n\`\`\`` : '*None (Empty)*',
            inline: false
        },
        {
            name: 'New Status',
            value: newStatus ? `\`\`\`\n${newStatus}\n\`\`\`` : '*Cleared (Empty)*',
            inline: false
        }
    );

    // 3. Emoji Changes
    let emojiText = 'None';
    if (emojis) {
        const parts = [];
        if (emojis.added && emojis.added.length > 0) {
            parts.push(`➕ **Added:** ${emojis.added.join(' ')}`);
        }
        if (emojis.removed && emojis.removed.length > 0) {
            parts.push(`➖ **Removed:** ${emojis.removed.join(' ')}`);
        }
        if (parts.length > 0) {
            emojiText = parts.join('\n');
        } else if (emojis.unchanged && emojis.unchanged.length > 0) {
            emojiText = `Unchanged (${emojis.unchanged.join(' ')})`;
        }
    }

    embed.addFields({
        name: 'Emoji Changes',
        value: emojiText,
        inline: false
    });

    return embed;
}

/**
 * Validates destination server/channel and delivers the audit embed safely.
 * @param {import('discord.js').Client} client
 * @param {Object} data
 * @returns {Promise<Object>}
 */
async function sendLog(client, data) {
    if (!client) {
        return { sent: false, error: 'Client not provided' };
    }

    try {
        const logChannelId = config.LOG_CHANNEL_ID;
        const logServerId = config.LOG_SERVER_ID;

        // 1. Fetch destination text channel
        const destChannel = await client.channels.fetch(logChannelId).catch(err => {
            console.error(`❌ [VC-Status Tracker] Could not fetch log channel ${logChannelId}:`, err.message);
            return null;
        });

        if (!destChannel) {
            console.error(`❌ [VC-Status Tracker] Destination channel ${logChannelId} not found.`);
            return { sent: false, error: 'Destination channel not found' };
        }

        // 2. Validate destination server (security isolation check)
        const guildId = destChannel.guild ? destChannel.guild.id : null;
        if (guildId !== logServerId) {
            console.error(`❌ [VC-Status Tracker] Security Alert: Log channel ${logChannelId} is in guild ${guildId}, expected server ${logServerId}! Aborting.`);
            return { sent: false, error: 'Destination server mismatch' };
        }

        // 3. Check bot permissions in destination channel
        if (destChannel.guild && typeof destChannel.permissionsFor === 'function') {
            const botMember = destChannel.guild.members.me || (typeof destChannel.guild.members.fetchMe === 'function' ? await destChannel.guild.members.fetchMe().catch(() => null) : null);
            if (botMember) {
                const perms = destChannel.permissionsFor(botMember);
                if (perms) {
                    if (!perms.has(PermissionFlagsBits.ViewChannel)) {
                        console.error(`❌ [VC-Status Tracker] Missing permission VIEW_CHANNEL in log channel ${logChannelId}`);
                        return { sent: false, missingPermission: 'ViewChannel' };
                    }
                    if (!perms.has(PermissionFlagsBits.SendMessages)) {
                        console.error(`❌ [VC-Status Tracker] Missing permission SEND_MESSAGES in log channel ${logChannelId}`);
                        return { sent: false, missingPermission: 'SendMessages' };
                    }
                    if (!perms.has(PermissionFlagsBits.EmbedLinks)) {
                        console.error(`❌ [VC-Status Tracker] Missing permission EMBED_LINKS in log channel ${logChannelId}`);
                        return { sent: false, missingPermission: 'EmbedLinks' };
                    }
                }
            }
        }

        // 4. Build and send the embed
        const embed = buildStatusEmbed(data);
        const sentMessage = await destChannel.send({ embeds: [embed] });

        console.log(`📡 [VC-Status Tracker] Audit log dispatched for channel ${data.channelId} to ${logChannelId} (Msg ID: ${sentMessage.id})`);
        return { sent: true, messageId: sentMessage.id };

    } catch (err) {
        console.error('❌ [VC-Status Tracker] Error sending audit log embed:', err.message);
        return { sent: false, error: err.message };
    }
}

module.exports = {
    buildStatusEmbed,
    sendLog
};
