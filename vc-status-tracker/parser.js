/**
 * Emoji and Status Parser
 * Analyzes voice channel status text for Unicode emojis, custom Discord emojis,
 * and computes granular diffs (added/removed emojis, status edited or cleared).
 */

// Regex for custom Discord emojis: <:name:id> or <a:name:id>
const CUSTOM_EMOJI_REGEX = /<a?:[a-zA-Z0-9_]+:\d+>/g;

// Regex for Unicode emojis using Unicode property escapes
const UNICODE_EMOJI_REGEX = /\p{Extended_Pictographic}/gu;

/**
 * Extract all emojis (custom Discord and standard Unicode) from text in order of appearance.
 * @param {string|null} text
 * @returns {string[]}
 */
function extractEmojis(text) {
    if (!text || typeof text !== 'string') return [];

    const emojis = [];

    // 1. Extract custom emojis first and replace with placeholder so they aren't double counted
    let cleanText = text;
    const customMatches = text.match(CUSTOM_EMOJI_REGEX) || [];
    customMatches.forEach(em => {
        emojis.push(em);
    });

    cleanText = text.replace(CUSTOM_EMOJI_REGEX, ' ');

    // 2. Extract standard Unicode emojis
    const unicodeMatches = cleanText.match(UNICODE_EMOJI_REGEX) || [];
    unicodeMatches.forEach(em => {
        emojis.push(em);
    });

    return emojis;
}

/**
 * Compare two lists of emojis and return added, removed, and unchanged lists.
 * @param {string[]} oldList
 * @param {string[]} newList
 * @returns {{ added: string[], removed: string[], unchanged: string[] }}
 */
function diffEmojis(oldList, newList) {
    const oldCopy = [...oldList];
    const newCopy = [...newList];
    const added = [];
    const unchanged = [];

    newCopy.forEach(em => {
        const idx = oldCopy.indexOf(em);
        if (idx !== -1) {
            unchanged.push(em);
            oldCopy.splice(idx, 1);
        } else {
            added.push(em);
        }
    });

    const removed = oldCopy; // Leftovers in oldCopy were removed

    return { added, removed, unchanged };
}

/**
 * Compute the complete status difference between old status and new status.
 * @param {string|null} oldStatus
 * @param {string|null} newStatus
 * @returns {Object}
 */
function diffStatus(oldStatus, newStatus) {
    const oldClean = oldStatus ? String(oldStatus).trim() : '';
    const newClean = newStatus ? String(newStatus).trim() : '';

    let action = 'unchanged';
    if (!oldClean && newClean) {
        action = 'created';
    } else if (oldClean && !newClean) {
        action = 'cleared';
    } else if (oldClean && newClean && oldClean !== newClean) {
        action = 'edited';
    }

    const oldEmojis = extractEmojis(oldClean);
    const newEmojis = extractEmojis(newClean);
    const emojiDiff = diffEmojis(oldEmojis, newEmojis);

    return {
        action,
        hasChanged: action !== 'unchanged',
        oldStatus: oldClean || null,
        newStatus: newClean || null,
        emojis: {
            old: oldEmojis,
            new: newEmojis,
            added: emojiDiff.added,
            removed: emojiDiff.removed,
            unchanged: emojiDiff.unchanged,
            hasEmojiChange: emojiDiff.added.length > 0 || emojiDiff.removed.length > 0
        }
    };
}

module.exports = {
    extractEmojis,
    diffEmojis,
    diffStatus
};
