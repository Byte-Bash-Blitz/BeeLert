const { Events } = require('discord.js');
const config = require('./config');
const { defaultTracker, VoiceChannelStatusTracker } = require('./tracker');
const parser = require('./parser');
const audit = require('./audit');
const logger = require('./logger');

let isInitialized = false;

/**
 * Initialize Voice Channel Status Tracking Service
 * @param {import('discord.js').Client} client
 * @returns {VoiceChannelStatusTracker}
 */
function init(client) {
    if (!client) {
        console.warn('⚠️ [VC-Status Tracker] Discord client not provided. Initialization skipped.');
        return null;
    }

    if (isInitialized) {
        console.log('ℹ️ [VC-Status Tracker] Service already initialized. Skipping duplicate listener attachment.');
        return defaultTracker;
    }

    console.log(`🔊 [VC-Status Tracker] Initializing Voice Channel Status Tracking Service (Target VC: ${config.TARGET_VOICE_CHANNEL_ID}, Log Channel: ${config.LOG_CHANNEL_ID})...`);

    // Register raw gateway packet listener to capture VOICE_CHANNEL_STATUS_UPDATE events
    client.on(Events.Raw, async (packet) => {
        try {
            await defaultTracker.handleRawPacket(client, packet);
        } catch (err) {
            console.error('❌ [VC-Status Tracker] Error handling raw gateway packet:', err.message);
        }
    });

    const onReady = () => {
        console.log(`🤖 [VC-Status Tracker] Active and monitoring voice channel ${config.TARGET_VOICE_CHANNEL_ID} (Log target: ${config.LOG_CHANNEL_ID} in server ${config.LOG_SERVER_ID})`);
    };

    if (client.isReady && client.isReady()) {
        onReady();
    } else {
        client.once(Events.ClientReady, onReady);
    }

    isInitialized = true;
    return defaultTracker;
}

module.exports = {
    init,
    config,
    tracker: defaultTracker,
    VoiceChannelStatusTracker,
    parser,
    audit,
    logger
};
