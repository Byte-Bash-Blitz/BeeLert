const path = require('path');

const AUDIO_DIR = process.env.CLAN_AUDIO_DIR || path.resolve(__dirname, '../assets/audio');

const config = {
    // Log server and channel
    LOG_SERVER_ID: process.env.CLAN_LOG_SERVER_ID || '1551622661254291578',
    LOG_CHANNEL_ID: process.env.CLAN_AUDIT_LOG_CHANNEL_ID || '1555597926510887012',

    // Actor correlation window in milliseconds
    AUDIT_LOG_WINDOW_MS: 15000,

    // Configurable default policy for unknown actor:
    // "If the actor is Unknown, log the event without playing audio."
    PLAY_AUDIO_ON_UNKNOWN: false,

    // Max duration for individual audio file playback safety timeout (ms)
    SINGLE_FILE_TIMEOUT_MS: 15000,

    // Max duration to wait for the entire audio sequence before forcing clean disconnect (ms)
    SEQUENCE_TIMEOUT_MS: 45000,

    // Deduplication window for identical status transitions (ms)
    DEDUP_WINDOW_MS: 4000,

    // Audio assets directory
    AUDIO_DIR,

    // Sequential meme audio files in exact playback order:
    // 1. vadivelu-nee-yaaru.mp3
    // 2. thambi-keela-erangu-pa.mp3
    // 3. seeman-buhaha.mp3
    MEME_AUDIO_SEQUENCE: [
        'vadivelu-nee-yaaru.mp3',
        'thambi-keela-erangu-pa.mp3',
        'seeman-buhaha.mp3'
    ],

    // Clan configurations
    CLANS: {
        AURA: {
            id: 'AURA',
            name: 'Aura',
            roleId: '1364585878282043479',
            voiceChannelId: '1497644357870682324'
        },
        LUMINA: {
            id: 'LUMINA',
            name: 'Lumina',
            roleId: '1364586296055431229',
            voiceChannelId: '1497644767813828648'
        },
        BELMONT: {
            id: 'BELMONT',
            name: 'Belmount',
            roleId: '1364584863880974386',
            voiceChannelId: '1497644587974394087'
        },
        SHADASTRIA: {
            id: 'SHADASTRIA',
            name: 'Shadastria',
            roleId: '1364586658628108390',
            voiceChannelId: '1497644966824906923'
        }
    },

    DEFAULT_ALERT_AUDIO: path.resolve(AUDIO_DIR, 'default_alert.mp3')
};

// Returns full absolute paths to the sequential meme audio files in exact order
config.getMemeAudioSequencePaths = function() {
    return config.MEME_AUDIO_SEQUENCE.map(filename => path.resolve(config.AUDIO_DIR, filename));
};

// Map each voiceChannelId to its Clan object for O(1) lookup
config.CLAN_BY_CHANNEL_ID = Object.values(config.CLANS).reduce((acc, clan) => {
    acc[clan.voiceChannelId] = clan;
    return acc;
}, {});

module.exports = config;
