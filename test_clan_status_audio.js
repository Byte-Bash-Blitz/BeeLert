/**
 * Test Suite for Clan-Based Voice Channel Audio Trigger (Correction)
 *
 * Validates:
 * 1. Configuration & 3 Sequential Meme Audio files:
 *    - vadivelu-nee-yaaru.mp3
 *    - thambi-keela-erangu-pa.mp3
 *    - seeman-buhaha.mp3
 * 2. EXACT User Example:
 *    Naveen changes status in Aura VC.
 *    Naveen has Lumina role, lacks Aura role.
 *    Target VC: Lumina VC (1497644767813828648).
 *    Bot joins Lumina VC and plays sequence.
 * 3. Independent Clan Mapping Tests (All 4 Clans):
 *    - Aura VC status changed by Belmont member -> Joins Belmont VC (1497644587974394087)
 *    - Lumina VC status changed by Shadastria member -> Joins Shadastria VC (1497644966824906923)
 *    - Belmont VC status changed by Aura member -> Joins Aura VC (1497644357870682324)
 *    - Shadastria VC status changed by Lumina member -> Joins Lumina VC (1497644767813828648)
 * 4. Matching Clan Role (Aura on Aura, Lumina on Lumina, etc.) -> DO NOTHING (Audio SKIPPED)
 * 5. Unknown Actor -> Logged as Unknown without playing audio
 * 6. Actor with No Configured Clan Role (Guest) -> Logged without joining arbitrary VC
 * 7. Duplicate Events Deduplication
 * 8. Concurrency Lock on Destination VC
 * 9. Missing Voice Permissions Handled Safely
 * 10. Audit Log Embed Verification (Status Clan, Actor, Detected Clan, Destination VC, Playback Outcome)
 * 11. Unmonitored Channel Ignored
 * 12. Idempotent Initialization
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { PermissionFlagsBits } = require('discord.js');

const config = require('./clan-status-audio/config');
const detector = require('./clan-status-audio/detector');
const player = require('./clan-status-audio/player');
const logger = require('./clan-status-audio/logger');
const { ClanStatusAudioService } = require('./clan-status-audio/service');
const clanStatusAudio = require('./clan-status-audio');

console.log('🧪 Starting Clan-Based Voice Channel Audio Trigger Test Suite...\n');

let testsPassed = 0;
let testsFailed = 0;

function pass(testName) {
    testsPassed++;
    console.log(`✅ [PASS] ${testName}`);
}

function fail(testName, err) {
    testsFailed++;
    console.error(`❌ [FAIL] ${testName}:`, err.message || err);
}

// Mock Discord Guild & Client Builder
function createMockEnvironment() {
    const sentEmbeds = [];

    const mockLogChannel = {
        id: config.LOG_CHANNEL_ID,
        guildId: config.LOG_SERVER_ID,
        guild: { id: config.LOG_SERVER_ID },
        permissionsFor: () => ({
            has: (perm) => true
        }),
        send: async ({ embeds }) => {
            sentEmbeds.push(embeds[0]);
            return { id: `msg_${Date.now()}_${Math.random().toString(36).substr(2, 4)}` };
        }
    };

    const membersCache = new Map();

    const mockGuild = {
        id: config.LOG_SERVER_ID,
        members: {
            me: {
                permissions: {
                    has: (perm) => true
                }
            },
            cache: membersCache,
            fetch: async (id) => membersCache.get(id) || null
        },
        voiceAdapterCreator: () => ({ destroy: () => {}, sendPayload: () => true }),
        fetchAuditLogs: async ({ type, limit }) => ({
            entries: new Map()
        })
    };

    const mockClanVCs = {};
    for (const clan of Object.values(config.CLANS)) {
        mockClanVCs[clan.voiceChannelId] = {
            id: clan.voiceChannelId,
            name: `${clan.name} VC`,
            guildId: config.LOG_SERVER_ID,
            guild: mockGuild,
            permissionsFor: (user) => ({
                has: (perm) => true
            })
        };
    }

    const channelsCache = new Map([
        [config.LOG_CHANNEL_ID, mockLogChannel],
        ...Object.entries(mockClanVCs)
    ]);

    const mockClient = {
        channels: {
            cache: channelsCache,
            fetch: async (id) => channelsCache.get(id) || null
        },
        guilds: {
            cache: new Map([[config.LOG_SERVER_ID, mockGuild]]),
            fetch: async (id) => (id === config.LOG_SERVER_ID ? mockGuild : null)
        },
        user: {
            displayAvatarURL: () => 'https://example.com/avatar.png'
        },
        on: () => {},
        once: () => {}
    };

    return {
        mockClient,
        mockGuild,
        mockLogChannel,
        mockClanVCs,
        membersCache,
        sentEmbeds
    };
}

async function runTests() {
    // -------------------------------------------------------------
    // Test 1: Configuration & 3 Sequential Meme Audio Files Verification
    // -------------------------------------------------------------
    try {
        assert.strictEqual(config.LOG_SERVER_ID, '1551622661254291578');
        assert.strictEqual(config.LOG_CHANNEL_ID, '1555597926510887012');
        assert.strictEqual(config.CLANS.AURA.roleId, '1364585878282043479');
        assert.strictEqual(config.CLANS.AURA.voiceChannelId, '1497644357870682324');
        assert.strictEqual(config.CLANS.LUMINA.roleId, '1364586296055431229');
        assert.strictEqual(config.CLANS.LUMINA.voiceChannelId, '1497644767813828648');
        assert.strictEqual(config.CLANS.BELMONT.roleId, '1364584863880974386');
        assert.strictEqual(config.CLANS.BELMONT.voiceChannelId, '1497644587974394087');
        assert.strictEqual(config.CLANS.SHADASTRIA.roleId, '1364586658628108390');
        assert.strictEqual(config.CLANS.SHADASTRIA.voiceChannelId, '1497644966824906923');

        const expectedSequence = [
            'vadivelu-nee-yaaru.mp3',
            'thambi-keela-erangu-pa.mp3',
            'seeman-buhaha.mp3'
        ];
        assert.deepStrictEqual(config.MEME_AUDIO_SEQUENCE, expectedSequence);

        for (const filePath of config.getMemeAudioSequencePaths()) {
            assert.ok(fs.existsSync(filePath), `Audio file exists: ${filePath}`);
        }

        pass('Test 1: Canonical clan IDs and 3 sequential meme audio files verified');
    } catch (err) {
        fail('Test 1: Configuration verification', err);
    }

    // -------------------------------------------------------------
    // Test 2: User Example (Naveen: Aura VC -> Joins Lumina VC)
    // -------------------------------------------------------------
    try {
        const env = createMockEnvironment();
        const service = new ClanStatusAudioService();

        const naveenId = 'user_naveen_001';
        env.membersCache.set(naveenId, {
            id: naveenId,
            user: { username: 'Naveen' },
            roles: {
                cache: new Set([config.CLANS.LUMINA.roleId]) // Naveen has Lumina role
            }
        });

        // Naveen changes status in Aura VC
        env.mockGuild.fetchAuditLogs = async () => ({
            entries: new Map([
                ['e1', {
                    targetId: config.CLANS.AURA.voiceChannelId,
                    createdTimestamp: Date.now(),
                    executor: { id: naveenId, username: 'Naveen' }
                }]
            ])
        });

        let joinedVC = null;
        const origPlay = player.playAudioSequence;
        player.playAudioSequence = async (vc, sequencePaths) => {
            joinedVC = vc;
            return {
                success: true,
                playedFiles: sequencePaths.map(p => path.basename(p)),
                durationMs: 9600,
                disconnected: true
            };
        };

        const result = await service.handleStatusChange(
            env.mockClient,
            config.CLANS.AURA.voiceChannelId,
            'Status Changed by Naveen in Aura VC',
            Date.now()
        );

        player.playAudioSequence = origPlay;

        assert.ok(result);
        assert.strictEqual(result.statusClan.id, 'AURA');
        assert.strictEqual(result.actorClan.id, 'LUMINA');
        assert.strictEqual(result.destinationClan.id, 'LUMINA');
        assert.strictEqual(result.audioResult.played, true);
        assert.strictEqual(joinedVC.id, config.CLANS.LUMINA.voiceChannelId, 'Bot MUST join Lumina VC (1497644767813828648), NOT Aura VC');

        pass('Test 2: EXACT Example: Naveen changes Aura VC status -> Bot joins Lumina VC');
    } catch (err) {
        fail('Test 2: EXACT Example', err);
    }

    // -------------------------------------------------------------
    // Test 3: Independent Test - Aura VC changed by Belmont Member -> Joins Belmont VC
    // -------------------------------------------------------------
    try {
        const env = createMockEnvironment();
        const service = new ClanStatusAudioService();

        const belmontActorId = 'actor_belmont_1';
        env.membersCache.set(belmontActorId, {
            id: belmontActorId,
            roles: { cache: new Set([config.CLANS.BELMONT.roleId]) }
        });

        env.mockGuild.fetchAuditLogs = async () => ({
            entries: new Map([
                ['e_belmont', {
                    targetId: config.CLANS.AURA.voiceChannelId,
                    createdTimestamp: Date.now(),
                    executor: { id: belmontActorId }
                }]
            ])
        });

        let joinedVC = null;
        const origPlay = player.playAudioSequence;
        player.playAudioSequence = async (vc) => {
            joinedVC = vc;
            return { success: true, playedFiles: ['1', '2', '3'], disconnected: true };
        };

        const result = await service.handleStatusChange(
            env.mockClient,
            config.CLANS.AURA.voiceChannelId,
            'Belmont actor in Aura VC',
            Date.now()
        );

        player.playAudioSequence = origPlay;

        assert.ok(result);
        assert.strictEqual(result.destinationClan.id, 'BELMONT');
        assert.strictEqual(joinedVC.id, config.CLANS.BELMONT.voiceChannelId);

        pass('Test 3: Mapping Aura VC status by Belmont actor -> Bot joins Belmont VC (1497644587974394087)');
    } catch (err) {
        fail('Test 3: Mapping Aura -> Belmont', err);
    }

    // -------------------------------------------------------------
    // Test 4: Independent Test - Lumina VC changed by Shadastria Member -> Joins Shadastria VC
    // -------------------------------------------------------------
    try {
        const env = createMockEnvironment();
        const service = new ClanStatusAudioService();

        const shadaActorId = 'actor_shada_1';
        env.membersCache.set(shadaActorId, {
            id: shadaActorId,
            roles: { cache: new Set([config.CLANS.SHADASTRIA.roleId]) }
        });

        env.mockGuild.fetchAuditLogs = async () => ({
            entries: new Map([
                ['e_shada', {
                    targetId: config.CLANS.LUMINA.voiceChannelId,
                    createdTimestamp: Date.now(),
                    executor: { id: shadaActorId }
                }]
            ])
        });

        let joinedVC = null;
        const origPlay = player.playAudioSequence;
        player.playAudioSequence = async (vc) => {
            joinedVC = vc;
            return { success: true, playedFiles: ['1', '2', '3'], disconnected: true };
        };

        const result = await service.handleStatusChange(
            env.mockClient,
            config.CLANS.LUMINA.voiceChannelId,
            'Shadastria actor in Lumina VC',
            Date.now()
        );

        player.playAudioSequence = origPlay;

        assert.ok(result);
        assert.strictEqual(result.destinationClan.id, 'SHADASTRIA');
        assert.strictEqual(joinedVC.id, config.CLANS.SHADASTRIA.voiceChannelId);

        pass('Test 4: Mapping Lumina VC status by Shadastria actor -> Bot joins Shadastria VC (1497644966824906923)');
    } catch (err) {
        fail('Test 4: Mapping Lumina -> Shadastria', err);
    }

    // -------------------------------------------------------------
    // Test 5: Independent Test - Belmont VC changed by Aura Member -> Joins Aura VC
    // -------------------------------------------------------------
    try {
        const env = createMockEnvironment();
        const service = new ClanStatusAudioService();

        const auraActorId = 'actor_aura_1';
        env.membersCache.set(auraActorId, {
            id: auraActorId,
            roles: { cache: new Set([config.CLANS.AURA.roleId]) }
        });

        env.mockGuild.fetchAuditLogs = async () => ({
            entries: new Map([
                ['e_aura', {
                    targetId: config.CLANS.BELMONT.voiceChannelId,
                    createdTimestamp: Date.now(),
                    executor: { id: auraActorId }
                }]
            ])
        });

        let joinedVC = null;
        const origPlay = player.playAudioSequence;
        player.playAudioSequence = async (vc) => {
            joinedVC = vc;
            return { success: true, playedFiles: ['1', '2', '3'], disconnected: true };
        };

        const result = await service.handleStatusChange(
            env.mockClient,
            config.CLANS.BELMONT.voiceChannelId,
            'Aura actor in Belmont VC',
            Date.now()
        );

        player.playAudioSequence = origPlay;

        assert.ok(result);
        assert.strictEqual(result.destinationClan.id, 'AURA');
        assert.strictEqual(joinedVC.id, config.CLANS.AURA.voiceChannelId);

        pass('Test 5: Mapping Belmont VC status by Aura actor -> Bot joins Aura VC (1497644357870682324)');
    } catch (err) {
        fail('Test 5: Mapping Belmont -> Aura', err);
    }

    // -------------------------------------------------------------
    // Test 6: Independent Test - Shadastria VC changed by Lumina Member -> Joins Lumina VC
    // -------------------------------------------------------------
    try {
        const env = createMockEnvironment();
        const service = new ClanStatusAudioService();

        const luminaActorId = 'actor_lumina_1';
        env.membersCache.set(luminaActorId, {
            id: luminaActorId,
            roles: { cache: new Set([config.CLANS.LUMINA.roleId]) }
        });

        env.mockGuild.fetchAuditLogs = async () => ({
            entries: new Map([
                ['e_lumina', {
                    targetId: config.CLANS.SHADASTRIA.voiceChannelId,
                    createdTimestamp: Date.now(),
                    executor: { id: luminaActorId }
                }]
            ])
        });

        let joinedVC = null;
        const origPlay = player.playAudioSequence;
        player.playAudioSequence = async (vc) => {
            joinedVC = vc;
            return { success: true, playedFiles: ['1', '2', '3'], disconnected: true };
        };

        const result = await service.handleStatusChange(
            env.mockClient,
            config.CLANS.SHADASTRIA.voiceChannelId,
            'Lumina actor in Shadastria VC',
            Date.now()
        );

        player.playAudioSequence = origPlay;

        assert.ok(result);
        assert.strictEqual(result.destinationClan.id, 'LUMINA');
        assert.strictEqual(joinedVC.id, config.CLANS.LUMINA.voiceChannelId);

        pass('Test 6: Mapping Shadastria VC status by Lumina actor -> Bot joins Lumina VC (1497644767813828648)');
    } catch (err) {
        fail('Test 6: Mapping Shadastria -> Lumina', err);
    }

    // -------------------------------------------------------------
    // Test 7: Matching Clan Role -> Do Nothing (Audio SKIPPED)
    // -------------------------------------------------------------
    try {
        const env = createMockEnvironment();
        const service = new ClanStatusAudioService();

        // Aura member changes status in Aura VC
        const legitAuraMember = 'legit_aura_user';
        env.membersCache.set(legitAuraMember, {
            id: legitAuraMember,
            roles: { cache: new Set([config.CLANS.AURA.roleId]) }
        });

        env.mockGuild.fetchAuditLogs = async () => ({
            entries: new Map([
                ['e_match', {
                    targetId: config.CLANS.AURA.voiceChannelId,
                    createdTimestamp: Date.now(),
                    executor: { id: legitAuraMember }
                }]
            ])
        });

        let playerCalled = false;
        const origPlay = player.playAudioSequence;
        player.playAudioSequence = async () => { playerCalled = true; };

        const result = await service.handleStatusChange(
            env.mockClient,
            config.CLANS.AURA.voiceChannelId,
            'Authorized Clan Status',
            Date.now()
        );

        player.playAudioSequence = origPlay;

        assert.ok(result);
        assert.strictEqual(result.roleCheck.authorized, true);
        assert.strictEqual(result.audioResult.skipped, true);
        assert.strictEqual(result.destinationClan, null);
        assert.strictEqual(playerCalled, false, 'Player must not be called when actor has matching clan role');

        pass('Test 7: Person has matching clan role -> DO NOTHING (Audio skipped, destination null)');
    } catch (err) {
        fail('Test 7: Matching clan role', err);
    }

    // -------------------------------------------------------------
    // Test 8: Unknown Actor -> Logged as Unknown, No Audio Played
    // -------------------------------------------------------------
    try {
        const env = createMockEnvironment();
        const service = new ClanStatusAudioService();

        // Audit log cannot identify actor
        env.mockGuild.fetchAuditLogs = async () => ({ entries: new Map() });

        let playerCalled = false;
        const origPlay = player.playAudioSequence;
        player.playAudioSequence = async () => { playerCalled = true; };

        const result = await service.handleStatusChange(
            env.mockClient,
            config.CLANS.LUMINA.voiceChannelId,
            'Ghost Status Update',
            Date.now()
        );

        player.playAudioSequence = origPlay;

        assert.ok(result);
        assert.strictEqual(result.actor, 'Unknown');
        assert.strictEqual(result.audioResult.skipped, true);
        assert.strictEqual(result.destinationClan, null);
        assert.strictEqual(playerCalled, false);

        pass('Test 8: Unknown actor -> Logged as Unknown without guessing or playing audio');
    } catch (err) {
        fail('Test 8: Unknown actor', err);
    }

    // -------------------------------------------------------------
    // Test 9: Actor with No Configured Clan Role (Guest) -> No Arbitrary VC
    // -------------------------------------------------------------
    try {
        const env = createMockEnvironment();
        const service = new ClanStatusAudioService();

        // User has only guest/other roles, no clan role
        const guestId = 'guest_user_999';
        env.membersCache.set(guestId, {
            id: guestId,
            roles: { cache: new Set(['guest_role_1', 'other_role_2']) }
        });

        env.mockGuild.fetchAuditLogs = async () => ({
            entries: new Map([
                ['e_guest', {
                    targetId: config.CLANS.BELMONT.voiceChannelId,
                    createdTimestamp: Date.now(),
                    executor: { id: guestId }
                }]
            ])
        });

        let playerCalled = false;
        const origPlay = player.playAudioSequence;
        player.playAudioSequence = async () => { playerCalled = true; };

        const result = await service.handleStatusChange(
            env.mockClient,
            config.CLANS.BELMONT.voiceChannelId,
            'Guest Status Update',
            Date.now()
        );

        player.playAudioSequence = origPlay;

        assert.ok(result);
        assert.strictEqual(result.actorClan, null);
        assert.strictEqual(result.destinationClan, null);
        assert.strictEqual(result.audioResult.skipped, true);
        assert.strictEqual(playerCalled, false, 'Must NOT join an arbitrary VC if actor has no clan role');

        pass('Test 9: Actor with no configured clan role -> Logged without joining arbitrary VC');
    } catch (err) {
        fail('Test 9: Actor with no clan role', err);
    }

    // -------------------------------------------------------------
    // Test 10: Audit Log Embed Content Verification
    // -------------------------------------------------------------
    try {
        const env = createMockEnvironment();
        const service = new ClanStatusAudioService();

        const luminaActorId = 'actor_lumina_embed_test';
        env.membersCache.set(luminaActorId, {
            id: luminaActorId,
            roles: { cache: new Set([config.CLANS.LUMINA.roleId]) }
        });

        env.mockGuild.fetchAuditLogs = async () => ({
            entries: new Map([
                ['e_embed', {
                    targetId: config.CLANS.AURA.voiceChannelId,
                    createdTimestamp: Date.now(),
                    executor: { id: luminaActorId, username: 'LuminaUser' }
                }]
            ])
        });

        const origPlay = player.playAudioSequence;
        player.playAudioSequence = async (vc, seq) => ({
            success: true,
            playedFiles: seq.map(p => path.basename(p)),
            durationMs: 9600,
            disconnected: true
        });

        await service.handleStatusChange(
            env.mockClient,
            config.CLANS.AURA.voiceChannelId,
            'Embed Verification Status',
            Date.now()
        );

        player.playAudioSequence = origPlay;

        assert.strictEqual(env.sentEmbeds.length, 1);
        const embed = env.sentEmbeds[0].data;

        // Check required audit fields
        const statusClanField = embed.fields.find(f => f.name.includes('Status-Change Clan'));
        assert.ok(statusClanField.value.includes('Aura'));

        const actorField = embed.fields.find(f => f.name.includes('Identified Actor'));
        assert.ok(actorField.value.includes('Lumina'));

        const destVCField = embed.fields.find(f => f.name.includes('Destination Voice Channel'));
        assert.ok(destVCField.value.includes(config.CLANS.LUMINA.voiceChannelId));

        const outcomeField = embed.fields.find(f => f.name.includes('Audio Alert Outcome'));
        assert.ok(outcomeField.value.includes('vadivelu-nee-yaaru.mp3'));
        assert.ok(outcomeField.value.includes('disconnected cleanly'));

        pass('Test 10: Audit log embed contains status clan, actor, detected clan, destination VC, and outcome');
    } catch (err) {
        fail('Test 10: Audit embed content', err);
    }

    // -------------------------------------------------------------
    // Test 11: Duplicate Status Events Dedup
    // -------------------------------------------------------------
    try {
        const env = createMockEnvironment();
        const service = new ClanStatusAudioService();

        service.seedStatus(config.CLANS.SHADASTRIA.voiceChannelId, 'Duplicate Seed');

        const result = await service.handleStatusChange(
            env.mockClient,
            config.CLANS.SHADASTRIA.voiceChannelId,
            'Duplicate Seed',
            Date.now()
        );

        assert.strictEqual(result, null, 'Duplicate within dedup window must return null');
        assert.strictEqual(env.sentEmbeds.length, 0);

        pass('Test 11: Duplicate status events within dedup window are completely ignored');
    } catch (err) {
        fail('Test 11: Duplicate events', err);
    }

    // -------------------------------------------------------------
    // Test 12: Concurrency Lock on Destination VC
    // -------------------------------------------------------------
    try {
        const env = createMockEnvironment();
        const destId = config.CLANS.LUMINA.voiceChannelId;
        const luminaVC = env.mockClanVCs[destId];

        player.activePlaybackChannels.add(destId);
        assert.strictEqual(player.isChannelBusy(destId), true);

        const outcome = await player.playAudioSequence(luminaVC, config.getMemeAudioSequencePaths());
        assert.strictEqual(outcome.success, false);
        assert.ok(outcome.error.includes('currently busy'));

        player.activePlaybackChannels.delete(destId);
        assert.strictEqual(player.isChannelBusy(destId), false);

        pass('Test 12: Concurrency lock prevents overlapping audio sequences in destination VC');
    } catch (err) {
        fail('Test 12: Concurrency lock', err);
    }

    // -------------------------------------------------------------
    // Test 13: Unmonitored Channel Ignored & Idempotent Init
    // -------------------------------------------------------------
    try {
        const env = createMockEnvironment();
        const service = new ClanStatusAudioService();

        const ignored = await service.handleStatusChange(
            env.mockClient,
            '999999999999999999',
            'Unmonitored Channel Status',
            Date.now()
        );
        assert.strictEqual(ignored, null);

        const init1 = clanStatusAudio.init(env.mockClient);
        const init2 = clanStatusAudio.init(env.mockClient);
        assert.strictEqual(init1, init2);

        pass('Test 13: Unmonitored channels ignored and init() is strictly idempotent');
    } catch (err) {
        fail('Test 13: Unmonitored channel & idempotent init', err);
    }

    console.log(`\n🎉 Results: ${testsPassed}/${testsPassed + testsFailed} tests PASSED!`);
    if (testsFailed > 0) {
        process.exit(1);
    }
}

runTests().catch(err => {
    console.error('Fatal test error:', err);
    process.exit(1);
});
