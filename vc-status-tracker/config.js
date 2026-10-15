// Configuration for Voice Channel Status Tracking Service
require('dotenv').config();

const TARGET_VOICE_CHANNEL_ID = process.env.VC_STATUS_TRACKER_CHANNEL_ID || '1497644357870682324';
const LOG_SERVER_ID = process.env.VC_STATUS_LOG_SERVER_ID || '1551622661254291578';
const LOG_CHANNEL_ID = process.env.VC_STATUS_LOG_CHANNEL_ID || '1555597926510887012';
const ENABLED = process.env.VC_STATUS_TRACKER_ENABLED !== 'false';

// Support future-ready additional channels if configured
function parseMonitoredChannels() {
    const channels = new Set([TARGET_VOICE_CHANNEL_ID]);
    const extra = process.env.VC_STATUS_ADDITIONAL_MONITORED_CHANNELS;
    if (extra) {
        extra.split(',').map(id => id.trim()).filter(Boolean).forEach(id => channels.add(id));
    }
    return channels;
}

const MONITORED_CHANNEL_IDS = parseMonitoredChannels();
const DEDUP_CACHE_LIMIT = 500;
const AUDIT_LOG_WINDOW_MS = 15000; // 15s window to correlate audit logs

module.exports = {
    TARGET_VOICE_CHANNEL_ID,
    LOG_SERVER_ID,
    LOG_CHANNEL_ID,
    ENABLED,
    MONITORED_CHANNEL_IDS,
    DEDUP_CACHE_LIMIT,
    AUDIT_LOG_WINDOW_MS
};
