const { Events } = require('discord.js');
const config = require('./config');
const { defaultService, ClanStatusAudioService } = require('./service');
const detector = require('./detector');
const player = require('./player');
const logger = require('./logger');

let isInitialized = false;

/**
 * Initialize Clan Voice Status Triggered Audio service.
 * @param {import('discord.js').Client} client
 * @returns {ClanStatusAudioService}
 */
function init(client) {
    if (!client) {
        console.warn('⚠️ [Clan Status Audio] Discord client not provided. Initialization skipped.');
        return null;
    }

    if (isInitialized) {
        console.log('ℹ️ [Clan Status Audio] Service already initialized. Skipping duplicate listener attachment.');
        return defaultService;
    }

    console.log(`🔊 [Clan Status Audio] Initializing Clan Voice Status Triggered Audio Service for 4 Clans (Log Channel: ${config.LOG_CHANNEL_ID} in Server: ${config.LOG_SERVER_ID})...`);

    // Register raw gateway packet listener to capture VOICE_CHANNEL_STATUS_UPDATE events
    client.on(Events.Raw, async (packet) => {
        try {
            await defaultService.handleRawPacket(client, packet);
        } catch (err) {
            console.error('❌ [Clan Status Audio] Error handling raw gateway packet:', err.message);
        }
    });

    const onReady = () => {
        console.log(`🤖 [Clan Status Audio] Active and monitoring 4 Clan VCs: AURA (${config.CLANS.AURA.voiceChannelId}), LUMINA (${config.CLANS.LUMINA.voiceChannelId}), BELMONT (${config.CLANS.BELMONT.voiceChannelId}), SHADASTRIA (${config.CLANS.SHADASTRIA.voiceChannelId})`);
    };

    if (client.isReady && client.isReady()) {
        onReady();
    } else {
        client.once(Events.ClientReady, onReady);
    }

    isInitialized = true;
    return defaultService;
}

module.exports = {
    init,
    config,
    service: defaultService,
    ClanStatusAudioService,
    detector,
    player,
    logger
};
