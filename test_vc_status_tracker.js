const assert = require('assert');
const { PermissionFlagsBits, AuditLogEvent, Events } = require('discord.js');
const vcStatusTracker = require('./vc-status-tracker');
const { VoiceChannelStatusTracker } = require('./vc-status-tracker/tracker');
const { diffStatus, extractEmojis, diffEmojis } = require('./vc-status-tracker/parser');
const { resolveActor } = require('./vc-status-tracker/audit');
const { buildStatusEmbed, sendLog } = require('./vc-status-tracker/logger');

console.log('🧪 Starting Voice Channel Status Tracking Test Suite...\n');

let passedTests = 0;
let totalTests = 0;

function runTest(testName, fn) {
    totalTests++;
    try {
        fn();
        console.log(`✅ [PASS] ${testName}`);
        passedTests++;
    } catch (err) {
        console.error(`❌ [FAIL] ${testName}:`, err.message);
        throw err;
    }
}

async function runAsyncTest(testName, fn) {
    totalTests++;
    try {
        await fn();
        console.log(`✅ [PASS] ${testName}`);
        passedTests++;
    } catch (err) {
        console.error(`❌ [FAIL] ${testName}:`, err.message);
        throw err;
    }
}

// Mock Discord Client builder
function createMockClient(options = {}) {
    const {
        hasViewAuditLog = true,
        auditLogEntries = [],
        logChannelExists = true,
        logServerId = '1551622661254291578',
        hasSendMessages = true,
        hasEmbedLinks = true,
        hasViewChannel = true,
        apiShouldFail = false
    } = options;

    const sentMessages = [];
    const targetVcId = '1497644357870682324';
    const logChannelId = '1555597926510887012';

    const mockPermissions = {
        has: (flag) => {
            if (flag === PermissionFlagsBits.ViewAuditLog) return hasViewAuditLog;
            if (flag === PermissionFlagsBits.SendMessages) return hasSendMessages;
            if (flag === PermissionFlagsBits.EmbedLinks) return hasEmbedLinks;
            if (flag === PermissionFlagsBits.ViewChannel) return hasViewChannel;
            return true;
        }
    };

    const mockGuild = {
        id: logServerId,
        members: {
            me: {
                id: 'bot_id_123',
                permissions: mockPermissions
            }
        },
        fetchAuditLogs: async ({ type, limit }) => {
            if (!hasViewAuditLog) {
                const err = new Error('DiscordAPIError[50013]: Missing Permissions');
                err.status = 403;
                throw err;
            }
            return {
                entries: new Map(auditLogEntries.map((e, idx) => [`entry_${idx}`, e]))
            };
        }
    };

    const mockVoiceChannel = {
        id: targetVcId,
        name: 'AURA',
        type: 2,
        guild: mockGuild,
        isVoiceBased: () => true
    };

    const mockLogTextChannel = logChannelExists ? {
        id: logChannelId,
        name: 'status-logs',
        type: 0,
        guild: mockGuild,
        permissionsFor: () => mockPermissions,
        send: async (payload) => {
            if (apiShouldFail) {
                const err = new Error('DiscordAPIError[429]: Rate limit exceeded');
                err.status = 429;
                throw err;
            }
            const msg = {
                id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                channelId: logChannelId,
                embeds: payload.embeds
            };
            sentMessages.push(msg);
            return msg;
        }
    } : null;

    return {
        targetVcId,
        logChannelId,
        logServerId,
        sentMessages,
        isReady: () => true,
        channels: {
            fetch: async (id) => {
                if (id === targetVcId) return mockVoiceChannel;
                if (id === logChannelId) return mockLogTextChannel;
                return null;
            }
        }
    };
}

async function main() {
    const targetVc = '1497644357870682324';
    const logServer = '1551622661254291578';
    const logChannel = '1555597926510887012';

    // TEST 1: Emoji extraction & diffing
    runTest('Test 1: Parser extracts Unicode and custom emojis and diffs correctly', () => {
        const text1 = 'Studying with 🎧 and <:bee:123456789>';
        const emojis1 = extractEmojis(text1);
        assert.deepStrictEqual(emojis1, ['<:bee:123456789>', '🎧']);

        const text2 = 'Gaming with 🎮 and <:bee:123456789> 🔥';
        const emojis2 = extractEmojis(text2);
        assert.deepStrictEqual(emojis2, ['<:bee:123456789>', '🎮', '🔥']);

        const diff = diffEmojis(emojis1, emojis2);
        assert.deepStrictEqual(diff.added, ['🎮', '🔥']);
        assert.deepStrictEqual(diff.removed, ['🎧']);
        assert.deepStrictEqual(diff.unchanged, ['<:bee:123456789>']);
    });

    // TEST 2: Status Created / Set event
    await runAsyncTest('Test 2: Status Set event is detected and logged to destination channel', async () => {
        const mockClient = createMockClient({
            auditLogEntries: [{
                targetId: targetVc,
                createdTimestamp: Date.now() - 1000,
                executor: { id: 'user_456', username: 'mod_alex', tag: 'mod_alex#1234' }
            }]
        });

        const tracker = new VoiceChannelStatusTracker({
            TARGET_VOICE_CHANNEL_ID: targetVc,
            LOG_SERVER_ID: logServer,
            LOG_CHANNEL_ID: logChannel,
            ENABLED: true,
            MONITORED_CHANNEL_IDS: new Set([targetVc]),
            DEDUP_CACHE_LIMIT: 100,
            AUDIT_LOG_WINDOW_MS: 15000
        });

        const result = await tracker.handleStatusChange(mockClient, targetVc, 'Chill coding 🎧', { oldStatus: null });

        assert.strictEqual(result.processed, true);
        assert.strictEqual(result.diff.action, 'created');
        assert.strictEqual(result.diff.newStatus, 'Chill coding 🎧');
        assert.strictEqual(result.actor.id, 'user_456');
        assert.strictEqual(result.actor.tag, 'mod_alex#1234');
        assert.strictEqual(mockClient.sentMessages.length, 1);

        const embedData = mockClient.sentMessages[0].embeds[0].data;
        assert.ok(embedData.title.includes('Status Set'));
        assert.strictEqual(embedData.fields[1].name, 'Verified Actor');
        assert.ok(embedData.fields[1].value.includes('user_456'));
    });

    // TEST 3: Status Edited event
    await runAsyncTest('Test 3: Status Edited event diffs old and new status with emoji changes', async () => {
        const mockClient = createMockClient({
            auditLogEntries: [{
                targetId: targetVc,
                createdTimestamp: Date.now() - 1000,
                executor: { id: 'user_789', username: 'admin_sarah', tag: 'admin_sarah' }
            }]
        });

        const tracker = new VoiceChannelStatusTracker({
            TARGET_VOICE_CHANNEL_ID: targetVc,
            LOG_SERVER_ID: logServer,
            LOG_CHANNEL_ID: logChannel,
            ENABLED: true,
            MONITORED_CHANNEL_IDS: new Set([targetVc]),
            DEDUP_CACHE_LIMIT: 100,
            AUDIT_LOG_WINDOW_MS: 15000
        });

        // Seed cache with previous status
        tracker.statusCache.set(targetVc, 'Chill coding 🎧');

        const result = await tracker.handleStatusChange(mockClient, targetVc, 'Competitive Valorant 🎮🔥');

        assert.strictEqual(result.processed, true);
        assert.strictEqual(result.diff.action, 'edited');
        assert.strictEqual(result.diff.oldStatus, 'Chill coding 🎧');
        assert.strictEqual(result.diff.newStatus, 'Competitive Valorant 🎮🔥');
        assert.deepStrictEqual(result.diff.emojis.added, ['🎮', '🔥']);
        assert.deepStrictEqual(result.diff.emojis.removed, ['🎧']);
        assert.strictEqual(mockClient.sentMessages.length, 1);

        const embedData = mockClient.sentMessages[0].embeds[0].data;
        assert.ok(embedData.title.includes('Status Edited'));
    });

    // TEST 4: Status Cleared event
    await runAsyncTest('Test 4: Status Cleared event sets action to cleared and logs appropriately', async () => {
        const mockClient = createMockClient({
            auditLogEntries: [{
                targetId: targetVc,
                createdTimestamp: Date.now() - 1000,
                executor: { id: 'user_clearer', username: 'moderator_dan', tag: 'moderator_dan' }
            }]
        });

        const tracker = new VoiceChannelStatusTracker({
            TARGET_VOICE_CHANNEL_ID: targetVc,
            LOG_SERVER_ID: logServer,
            LOG_CHANNEL_ID: logChannel,
            ENABLED: true,
            MONITORED_CHANNEL_IDS: new Set([targetVc]),
            DEDUP_CACHE_LIMIT: 100,
            AUDIT_LOG_WINDOW_MS: 15000
        });

        tracker.statusCache.set(targetVc, 'Active Meeting 📢');

        const result = await tracker.handleStatusChange(mockClient, targetVc, null); // Status cleared

        assert.strictEqual(result.processed, true);
        assert.strictEqual(result.diff.action, 'cleared');
        assert.strictEqual(result.diff.oldStatus, 'Active Meeting 📢');
        assert.strictEqual(result.diff.newStatus, null);
        assert.strictEqual(tracker.statusCache.get(targetVc), null);
        assert.strictEqual(mockClient.sentMessages.length, 1);

        const embedData = mockClient.sentMessages[0].embeds[0].data;
        assert.ok(embedData.title.includes('Status Cleared'));
    });

    // TEST 5: Unknown Actor when audit log permissions are missing
    await runAsyncTest('Test 5: Never guesses actor — records Unknown when audit logs are inaccessible', async () => {
        const mockClient = createMockClient({ hasViewAuditLog: false }); // Missing permission

        const tracker = new VoiceChannelStatusTracker({
            TARGET_VOICE_CHANNEL_ID: targetVc,
            LOG_SERVER_ID: logServer,
            LOG_CHANNEL_ID: logChannel,
            ENABLED: true,
            MONITORED_CHANNEL_IDS: new Set([targetVc]),
            DEDUP_CACHE_LIMIT: 100,
            AUDIT_LOG_WINDOW_MS: 15000
        });

        const result = await tracker.handleStatusChange(mockClient, targetVc, 'Secret status 🔒', { oldStatus: null });

        assert.strictEqual(result.processed, true);
        assert.strictEqual(result.actor, 'Unknown', 'Must strictly record Unknown when unverified');
        assert.strictEqual(mockClient.sentMessages.length, 1);

        const embedData = mockClient.sentMessages[0].embeds[0].data;
        assert.ok(embedData.fields[1].value.includes('Unknown'));
    });

    // TEST 6: Duplicate status update is prevented
    await runAsyncTest('Test 6: Duplicate events with same status transition are rejected by dedup', async () => {
        const mockClient = createMockClient();
        const tracker = new VoiceChannelStatusTracker({
            TARGET_VOICE_CHANNEL_ID: targetVc,
            LOG_SERVER_ID: logServer,
            LOG_CHANNEL_ID: logChannel,
            ENABLED: true,
            MONITORED_CHANNEL_IDS: new Set([targetVc]),
            DEDUP_CACHE_LIMIT: 100,
            AUDIT_LOG_WINDOW_MS: 15000
        });

        // First transition
        const res1 = await tracker.handleStatusChange(mockClient, targetVc, 'Discussion room 💬', { oldStatus: null });
        assert.strictEqual(res1.processed, true);
        assert.strictEqual(mockClient.sentMessages.length, 1);

        // Second transition to exact same status
        const res2 = await tracker.handleStatusChange(mockClient, targetVc, 'Discussion room 💬');
        assert.strictEqual(res2.processed, false);
        assert.strictEqual(res2.reason, 'No status change detected');
        assert.strictEqual(mockClient.sentMessages.length, 1, 'Should NOT send second message');
    });

    // TEST 7: Security check — Destination server mismatch is rejected
    await runAsyncTest('Test 7: Security guard rejects log channel if not in server 1551622661254291578', async () => {
        const mockClient = createMockClient({ logServerId: '1163002451746623528' }); // Wrong server (Main server instead of Clan server)

        const tracker = new VoiceChannelStatusTracker({
            TARGET_VOICE_CHANNEL_ID: targetVc,
            LOG_SERVER_ID: logServer, // 1551622661254291578
            LOG_CHANNEL_ID: logChannel,
            ENABLED: true,
            MONITORED_CHANNEL_IDS: new Set([targetVc]),
            DEDUP_CACHE_LIMIT: 100,
            AUDIT_LOG_WINDOW_MS: 15000
        });

        const result = await tracker.handleStatusChange(mockClient, targetVc, 'Security check 🛡️', { oldStatus: null });

        assert.strictEqual(result.processed, true);
        assert.strictEqual(result.logResult.sent, false);
        assert.strictEqual(result.logResult.error, 'Destination server mismatch');
        assert.strictEqual(mockClient.sentMessages.length, 0);
    });

    // TEST 8: Missing SendMessages or EmbedLinks permission in log channel
    await runAsyncTest('Test 8: Missing permissions in log channel handled safely without crash', async () => {
        const mockClient = createMockClient({ hasEmbedLinks: false });

        const tracker = new VoiceChannelStatusTracker({
            TARGET_VOICE_CHANNEL_ID: targetVc,
            LOG_SERVER_ID: logServer,
            LOG_CHANNEL_ID: logChannel,
            ENABLED: true,
            MONITORED_CHANNEL_IDS: new Set([targetVc]),
            DEDUP_CACHE_LIMIT: 100,
            AUDIT_LOG_WINDOW_MS: 15000
        });

        const result = await tracker.handleStatusChange(mockClient, targetVc, 'Permission check ⚠️', { oldStatus: null });

        assert.strictEqual(result.processed, true);
        assert.strictEqual(result.logResult.sent, false);
        assert.strictEqual(result.logResult.missingPermission, 'EmbedLinks');
        assert.strictEqual(mockClient.sentMessages.length, 0);
    });

    // TEST 9: API Error / Rate limit handling
    await runAsyncTest('Test 9: Discord API rate limit (429) caught safely without uncaught exception', async () => {
        const mockClient = createMockClient({ apiShouldFail: true });

        const tracker = new VoiceChannelStatusTracker({
            TARGET_VOICE_CHANNEL_ID: targetVc,
            LOG_SERVER_ID: logServer,
            LOG_CHANNEL_ID: logChannel,
            ENABLED: true,
            MONITORED_CHANNEL_IDS: new Set([targetVc]),
            DEDUP_CACHE_LIMIT: 100,
            AUDIT_LOG_WINDOW_MS: 15000
        });

        const result = await tracker.handleStatusChange(mockClient, targetVc, 'Rate limit test ⏱️', { oldStatus: null });

        assert.strictEqual(result.processed, true);
        assert.strictEqual(result.logResult.sent, false);
        assert.ok(result.logResult.error.includes('429'));
    });

    // TEST 10: Unmonitored channel ignored
    await runAsyncTest('Test 10: Status changes on unmonitored channels are ignored', async () => {
        const mockClient = createMockClient();
        const tracker = new VoiceChannelStatusTracker({
            TARGET_VOICE_CHANNEL_ID: targetVc,
            LOG_SERVER_ID: logServer,
            LOG_CHANNEL_ID: logChannel,
            ENABLED: true,
            MONITORED_CHANNEL_IDS: new Set([targetVc]),
            DEDUP_CACHE_LIMIT: 100,
            AUDIT_LOG_WINDOW_MS: 15000
        });

        const result = await tracker.handleStatusChange(mockClient, '999999999999999999', 'Ignored status');
        assert.strictEqual(result.processed, false);
        assert.strictEqual(result.reason, 'Channel not monitored');
        assert.strictEqual(mockClient.sentMessages.length, 0);
    });

    // TEST 11: Raw Gateway Packet routing
    await runAsyncTest('Test 11: handleRawPacket routes VOICE_CHANNEL_STATUS_UPDATE to status change', async () => {
        const mockClient = createMockClient({
            auditLogEntries: [{
                targetId: targetVc,
                createdTimestamp: Date.now() - 500,
                executor: { id: 'user_gateway', tag: 'gateway_tester#0001' }
            }]
        });

        const tracker = new VoiceChannelStatusTracker({
            TARGET_VOICE_CHANNEL_ID: targetVc,
            LOG_SERVER_ID: logServer,
            LOG_CHANNEL_ID: logChannel,
            ENABLED: true,
            MONITORED_CHANNEL_IDS: new Set([targetVc]),
            DEDUP_CACHE_LIMIT: 100,
            AUDIT_LOG_WINDOW_MS: 15000
        });

        // Simulate Gateway packet
        const packet = {
            t: 'VOICE_CHANNEL_STATUS_UPDATE',
            d: {
                id: targetVc,
                guild_id: logServer,
                status: 'Live stream active 🔴'
            }
        };

        await tracker.handleRawPacket(mockClient, packet);

        assert.strictEqual(mockClient.sentMessages.length, 1);
        const embedData = mockClient.sentMessages[0].embeds[0].data;
        const newStatusField = embedData.fields.find(f => f.name === 'New Status');
        assert.ok(newStatusField && newStatusField.value.includes('Live stream active 🔴'));
    });

    // TEST 12: Idempotent initialization
    runTest('Test 12: init() registers exactly once and ignores repeated calls', () => {
        let listenerCount = 0;
        const mockClient = {
            on: (event, fn) => {
                if (event === Events.Raw) listenerCount++;
            },
            isReady: () => true
        };

        vcStatusTracker.init(mockClient);
        assert.strictEqual(listenerCount, 1);
        vcStatusTracker.init(mockClient); // Second call
        assert.strictEqual(listenerCount, 1, 'Should NOT register duplicate raw listener');
    });

    console.log(`\n🎉 Results: ${passedTests}/${totalTests} tests PASSED!`);
}

main().catch(err => {
    console.error('Fatal test error:', err);
    process.exit(1);
});
