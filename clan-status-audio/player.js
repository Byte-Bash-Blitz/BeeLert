const fs = require('fs');
const path = require('path');
const { PermissionFlagsBits } = require('discord.js');
const {
    joinVoiceChannel,
    createAudioPlayer,
    createAudioResource,
    AudioPlayerStatus,
    VoiceConnectionStatus,
    entersState
} = require('@discordjs/voice');
const config = require('./config');

// Tracks active playback locks per voice channel ID to prevent overlapping sequences
const activePlaybackChannels = new Set();

/**
 * Check if a channel currently has an active audio playback session.
 * @param {string} channelId
 * @returns {boolean}
 */
function isChannelBusy(channelId) {
    return activePlaybackChannels.has(channelId);
}

/**
 * Helper to play a single audio file on an existing player and connection.
 * Resolves when the audio transitions to Idle.
 *
 * @param {import('@discordjs/voice').AudioPlayer} player
 * @param {import('@discordjs/voice').VoiceConnection} connection
 * @param {string} filePath
 * @param {number} timeoutMs
 * @returns {Promise<void>}
 */
function playSingleResource(player, connection, filePath, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
        let timer = null;

        const cleanupListeners = () => {
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
            player.removeListener('stateChange', onStateChange);
            player.removeListener(AudioPlayerStatus.Idle, onIdle);
            player.removeListener('error', onError);
            if (connection) {
                connection.removeListener(VoiceConnectionStatus.Disconnected, onDisconnect);
                connection.removeListener('error', onConnError);
            }
        };

        const onStateChange = (oldState, newState) => {
            if (oldState.status === AudioPlayerStatus.Playing && newState.status === AudioPlayerStatus.Idle) {
                cleanupListeners();
                resolve();
            }
        };

        const onIdle = () => {
            cleanupListeners();
            resolve();
        };

        const onError = (err) => {
            cleanupListeners();
            reject(new Error(`Player error playing ${path.basename(filePath)}: ${err.message}`));
        };

        const onDisconnect = () => {
            cleanupListeners();
            reject(new Error(`Voice connection unexpectedly disconnected during ${path.basename(filePath)}`));
        };

        const onConnError = (err) => {
            cleanupListeners();
            reject(new Error(`Voice connection error: ${err.message}`));
        };

        timer = setTimeout(() => {
            cleanupListeners();
            reject(new Error(`Playback timed out after ${timeoutMs}ms for ${path.basename(filePath)}`));
        }, timeoutMs);

        player.on('stateChange', onStateChange);
        player.on(AudioPlayerStatus.Idle, onIdle);
        player.on('error', onError);

        if (connection) {
            connection.on(VoiceConnectionStatus.Disconnected, onDisconnect);
            connection.on('error', onConnError);
        }

        try {
            const resource = createAudioResource(filePath);
            player.play(resource);
        } catch (err) {
            cleanupListeners();
            reject(err);
        }
    });
}

/**
 * Plays a list of audio files sequentially in a Discord Voice Channel.
 * The bot remains connected throughout the entire sequence, plays each file to completion,
 * and then automatically disconnects in the cleanup path.
 *
 * @param {import('discord.js').VoiceChannel} voiceChannel - Target Discord Voice Channel
 * @param {string[]} audioFilePaths - List of absolute file paths to play in order
 * @param {Object} [options]
 * @param {number} [options.singleFileTimeoutMs] - Per-file timeout in ms
 * @param {number} [options.sequenceTimeoutMs] - Overall sequence timeout in ms
 * @param {Function} [options.onProgress] - Callback (step, total, fileName)
 * @returns {Promise<{ success: boolean, playedFiles: string[], error?: string, durationMs?: number, disconnected: boolean }>}
 */
async function playAudioSequence(voiceChannel, audioFilePaths, options = {}) {
    if (!voiceChannel || !voiceChannel.guild) {
        return { success: false, playedFiles: [], error: 'Invalid voice channel provided', disconnected: false };
    }

    const channelId = voiceChannel.id;
    const guild = voiceChannel.guild;
    const singleTimeout = options.singleFileTimeoutMs || config.SINGLE_FILE_TIMEOUT_MS;
    const overallTimeout = options.sequenceTimeoutMs || config.SEQUENCE_TIMEOUT_MS;

    // Concurrency Lock: Prevent multiple audio playbacks simultaneously in this VC
    if (activePlaybackChannels.has(channelId)) {
        return {
            success: false,
            playedFiles: [],
            error: `Voice channel ${channelId} is currently busy playing audio`,
            disconnected: false
        };
    }

    // Pre-flight file validation: Verify all files exist before connecting
    if (!Array.isArray(audioFilePaths) || audioFilePaths.length === 0) {
        return { success: false, playedFiles: [], error: 'No audio files provided in sequence', disconnected: false };
    }

    for (const filePath of audioFilePaths) {
        if (!filePath || !fs.existsSync(filePath)) {
            return {
                success: false,
                playedFiles: [],
                error: `Audio file does not exist: ${filePath ? path.basename(filePath) : 'unknown'}`,
                disconnected: false
            };
        }
    }

    // Permission Check
    try {
        const botUser = guild.members?.me || (typeof guild.members?.fetchMe === 'function' ? await guild.members.fetchMe().catch(() => null) : null) || guild.client?.user;
        if (botUser && typeof voiceChannel.permissionsFor === 'function') {
            const perms = voiceChannel.permissionsFor(botUser);
            if (perms) {
                if (!perms.has(PermissionFlagsBits.Connect)) {
                    return { success: false, playedFiles: [], error: 'Missing CONNECT permission for voice channel', disconnected: false };
                }
                if (!perms.has(PermissionFlagsBits.Speak)) {
                    return { success: false, playedFiles: [], error: 'Missing SPEAK permission for voice channel', disconnected: false };
                }
            }
        }
    } catch (permErr) {
        console.warn(`⚠️ [Clan Audio Player] Permission check warning for VC ${channelId}:`, permErr.message);
    }

    activePlaybackChannels.add(channelId);
    let connection = null;
    let player = null;
    let sequenceTimer = null;
    const startTime = Date.now();
    const playedFiles = [];

    try {
        connection = joinVoiceChannel({
            channelId: channelId,
            guildId: guild.id,
            adapterCreator: guild.voiceAdapterCreator
        });

        if (typeof entersState === 'function' && connection.state?.status !== VoiceConnectionStatus.Ready) {
            try {
                await entersState(connection, VoiceConnectionStatus.Ready, 5000);
            } catch (_) {
                // If entersState fails or unhandled in test mock, continue smoothly
            }
        }

        player = createAudioPlayer();
        connection.subscribe(player);

        // Sequence-wide safety net timer
        const sequenceTimeoutPromise = new Promise((_, reject) => {
            sequenceTimer = setTimeout(() => {
                reject(new Error(`Entire sequence timed out after ${overallTimeout}ms`));
            }, overallTimeout);
        });

        const sequencePlaybackPromise = (async () => {
            for (let i = 0; i < audioFilePaths.length; i++) {
                const targetFile = audioFilePaths[i];
                const baseName = path.basename(targetFile);

                console.log(`🎵 [Clan Audio Player] [${i + 1}/${audioFilePaths.length}] Playing ${baseName} in VC ${channelId}...`);
                await playSingleResource(player, connection, targetFile, singleTimeout);
                playedFiles.push(baseName);

                if (typeof options.onProgress === 'function') {
                    try {
                        options.onProgress(i + 1, audioFilePaths.length, baseName);
                    } catch (_) {}
                }
            }
        })();

        // Race playback sequence against total sequence timeout
        await Promise.race([sequencePlaybackPromise, sequenceTimeoutPromise]);

        const durationMs = Date.now() - startTime;
        console.log(`✅ [Clan Audio Player] Sequence finished in VC ${channelId} (${durationMs}ms, ${playedFiles.length} files). Disconnecting automatically...`);

        return {
            success: true,
            playedFiles,
            durationMs,
            disconnected: true
        };
    } catch (err) {
        console.error(`❌ [Clan Audio Player] Sequence playback error in VC ${channelId}:`, err.message);
        return {
            success: false,
            playedFiles,
            error: err.message,
            disconnected: true
        };
    } finally {
        if (sequenceTimer) {
            clearTimeout(sequenceTimer);
            sequenceTimer = null;
        }
        if (player && typeof player.stop === 'function') {
            try { player.stop(); } catch (_) {}
        }
        if (connection && typeof connection.destroy === 'function' && connection.state?.status !== VoiceConnectionStatus.Destroyed) {
            try {
                connection.destroy();
                console.log(`🔌 [Clan Audio Player] Bot automatically left voice channel ${channelId}.`);
            } catch (_) {}
        }
        activePlaybackChannels.delete(channelId);
    }
}

/**
 * Backward compatibility wrapper: Play single clan audio or list.
 */
async function playClanAudio(voiceChannel, audioFilePathOrList, options = {}) {
    const list = Array.isArray(audioFilePathOrList) ? audioFilePathOrList : [audioFilePathOrList];
    return playAudioSequence(voiceChannel, list, options);
}

module.exports = {
    playAudioSequence,
    playClanAudio,
    isChannelBusy,
    activePlaybackChannels
};
