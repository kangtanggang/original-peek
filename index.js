// Tap a translated paragraph to unfold its original text.
// Reads message.mes and message.extra.display_text only; chat data is never changed.
import { chooseLine, findLines, keyOf, locateLine, nthOf, pairTexts } from './align.js';

const MODULE_NAME = 'st_original_peek';
const PEEK_CLASS = 'sop-original';
const CLICKABLE_CLASS = 'sop-clickable';

const BLOCKS = 'p, li, blockquote, h1, h2, h3, h4, h5, h6';
// Anything with a click behaviour of its own, or whose text is not story text.
const IGNORED = 'a, button, input, textarea, select, label, summary, details, table, img, video, audio, iframe, '
    + 'code, pre, [onclick], [role="button"], [contenteditable="true"], .menu_button, sup[class*="nrt-"]';

const defaultSettings = Object.freeze({
    enabled: true,
    userMessages: true,
    restoreCards: true,
    fontSize: 90,
});

/** Paired lines per message; recomputed when either text changes. */
const cache = new WeakMap();

function getSettings() {
    const { extensionSettings } = SillyTavern.getContext();
    extensionSettings[MODULE_NAME] = { ...defaultSettings, ...extensionSettings[MODULE_NAME] };
    return extensionSettings[MODULE_NAME];
}

function getLines(message) {
    const { mes } = message;
    const shown = message.extra.display_text;
    let entry = cache.get(message);
    if (!entry || entry.mes !== mes || entry.shown !== shown) {
        entry = { mes, shown, lines: pairTexts(fillNames(shown, message), fillNames(mes, message)) };
        cache.set(message, entry);
    }
    return entry.lines;
}

/** Only the names: running other macros again could roll dice or change variables. */
function fillNames(text, message) {
    const { name1, name2 } = SillyTavern.getContext();
    return text
        .replace(/\{\{user\}\}/gi, () => name1 ?? '')
        .replace(/\{\{char\}\}/gi, () => (message.is_user ? name2 : message.name) ?? '');
}

const isPeek = (node) => node?.nodeType === Node.ELEMENT_NODE && node.classList.contains(PEEK_CLASS);

/** The lines of a block: its nodes between line breaks, without nested blocks and opened originals. */
function segmentsOf(block) {
    const segments = [];
    let nodes = [];
    const close = (end) => {
        if (nodes.some(node => keyOf(node.textContent))) segments.push({ block, nodes, end });
        nodes = [];
    };
    for (const node of block.childNodes) {
        if (isPeek(node)) continue;
        if (node.nodeType === Node.ELEMENT_NODE && node.matches(`${BLOCKS}, ul, ol, div`)) close(nodes.at(-1));
        else if (node.nodeName === 'BR') close(node);
        else nodes.push(node);
    }
    close(nodes.at(-1));
    return segments;
}

function textOf({ nodes }) {
    return nodes.map(node => {
        if (node.nodeType !== Node.ELEMENT_NODE) return node.textContent;
        const copy = node.cloneNode(true);
        copy.querySelectorAll('sup[class*="nrt-"]').forEach(el => el.remove());
        return copy.matches('sup[class*="nrt-"]') ? '' : copy.textContent;
    }).join('');
}

/** The line that was clicked: by element, else by the nearest line on screen. */
function clickedSegment(segments, event) {
    if (segments.length < 2) return segments[0];
    const byElement = segments.find(({ nodes }) => nodes.some(node => node.contains(event.target)));
    if (byElement) return byElement;
    let nearest = null;
    let distance = Infinity;
    for (const segment of segments) {
        const range = document.createRange();
        range.setStartBefore(segment.nodes[0]);
        range.setEndAfter(segment.nodes.at(-1));
        for (const { top, bottom } of range.getClientRects()) {
            const gap = Math.max(top - event.clientY, event.clientY - bottom, 0);
            if (gap < distance) [nearest, distance] = [segment, gap];
        }
    }
    return nearest;
}

/** All lines of a message, in order. */
function allSegments(textElement) {
    return [...textElement.querySelectorAll(`${BLOCKS}, div`)]
        .filter(block => !block.closest(`.${PEEK_CLASS}`))
        .flatMap(segmentsOf);
}

/** The stored line behind a clicked one: by its text, else by its place between its neighbours. */
function lineFor(textElement, segment, message) {
    const lines = getLines(message);
    const text = textOf(segment);
    const { found, exact } = findLines(lines, text);
    if (found.length === 1) return found[0];

    const all = allSegments(textElement);
    const isClicked = (other) => other.nodes[0] === segment.nodes[0];
    if (exact) {
        // Equal lines before this one tell repeated lines apart
        const earlier = all.slice(0, Math.max(0, all.findIndex(isClicked)));
        return nthOf(found, earlier.filter(other => keyOf(textOf(other)) === keyOf(text)).length);
    }

    const story = all.filter(({ block }) => {
        const ignored = block.closest(IGNORED);
        return !ignored || !textElement.contains(ignored);
    });
    const index = story.findIndex(isClicked);
    if (index < 0) return found[0] ?? null;
    const texts = story.map(textOf);
    if (found.length) return chooseLine(lines, texts, index);
    const located = locateLine(lines, texts, index);
    return located && { ...located, located: true };
}

/** Text with the usual chat markup (*italic*, **bold**, "speech"), built without HTML parsing. */
function appendMarkup(parent, text) {
    const markup = /\*\*(.+?)\*\*|\*(.+?)\*|(".+?"|“.+?”)/g;
    let last = 0;
    for (const match of text.matchAll(markup)) {
        parent.append(text.slice(last, match.index));
        const [, bold, italic, speech] = match;
        const element = document.createElement(bold ? 'strong' : italic ? 'em' : 'q');
        if (speech) {
            element.append(speech[0]);
            appendMarkup(element, speech.slice(1, -1));
            element.append(speech.at(-1));
        } else {
            appendMarkup(element, bold ?? italic);
        }
        parent.append(element);
        last = match.index + match[0].length;
    }
    parent.append(text.slice(last));
}

function buildPeek({ original, guess, located }) {
    const peek = document.createElement('div');
    peek.className = PEEK_CLASS;
    if (guess || located) {
        const caption = document.createElement('div');
        caption.className = 'sop-label';
        caption.textContent = guess ? '짝을 찾지 못해 비슷한 위치의 원문을 보여줍니다' : '위치로 찾은 원문';
        peek.append(caption);
    }
    for (const text of original) {
        const line = document.createElement('div');
        line.className = 'sop-line';
        appendMarkup(line, text);
        peek.append(line);
    }
    return peek;
}

/** What a click on a segment opens, or null. */
function originalFor(textElement, segment, message) {
    const line = lineFor(textElement, segment, message);
    // No such line in the translation: decoration, or the original is on screen already.
    return !line || line.original.map(keyOf).join('') === line.key ? null : line;
}

function toggle({ textElement, block, message }, event) {
    const segments = segmentsOf(block);
    const segment = clickedSegment(segments, event);
    if (!segment) return;

    // A one-line paragraph gets its original below it, a line of a longer one inside, after its break.
    const anchor = segments.length === 1 && /^(P|H\d)$/.test(block.tagName) ? block : segment.end;
    if (isPeek(anchor.nextSibling)) {
        anchor.nextSibling.remove();
        return;
    }

    const line = originalFor(textElement, segment, message);
    if (line) anchor.after(buildPeek(line));
}

/** The translated paragraph under the pointer, or null where clicks are left alone. */
function targetOf(event) {
    const settings = getSettings();
    if (!settings.enabled || !(event.target instanceof Element)) return null;

    const textElement = event.target.closest('.mes_text');
    if (!textElement || event.target === textElement || event.target.closest(`.${PEEK_CLASS}`)) return null;
    // Regexes may put speech in boxes of their own, hence div
    const block = event.target.closest(`${BLOCKS}, div`);
    if (!block || block === textElement || !textElement.contains(block)) return null;

    const ignored = event.target.closest(IGNORED);
    if (ignored && textElement.contains(ignored)) return null;

    const messageElement = textElement.closest('.mes');
    // Message picking mode (delete): the click selects the message.
    if (messageElement?.querySelector('.del_checkbox')?.offsetParent) return null;

    const message = SillyTavern.getContext().chat[Number(messageElement?.getAttribute('mesid'))];
    const shown = message?.extra?.display_text;
    if (typeof shown !== 'string' || !shown || shown === message.mes) return null;
    if (message.is_user && !settings.userMessages) return null;

    return { textElement, block, message };
}

function onChatClick(event) {
    if (event.defaultPrevented || !window.getSelection()?.isCollapsed) return;
    const target = targetOf(event);
    if (target) toggle(target, event);
}

/** The line under the pointer; it is looked up once, when the pointer enters it. */
let hovered = null;

function clearHover() {
    hovered?.block.classList.remove(CLICKABLE_CLASS);
    hovered = null;
}

/** Shows the hand cursor where a click opens or closes an original. */
function onChatHover(event) {
    // Selecting text by dragging
    if (event.buttons) return;
    const target = targetOf(event);
    if (!target) return clearHover();

    const { textElement, block, message } = target;
    if (hovered?.block === block && hovered.single) return;
    const segments = segmentsOf(block);
    const segment = clickedSegment(segments, event);
    if (segment && hovered?.node === segment.nodes[0]) return;

    clearHover();
    hovered = { block, node: segment?.nodes[0], single: segments.length < 2 };
    block.classList.toggle(CLICKABLE_CLASS, !!segment && !!originalFor(textElement, segment, message));
}

// --- Tavern Helper cards ---
// Translators redraw a message without telling Tavern Helper, so its HTML cards fall back to
// plain code blocks. Notice such code blocks and ask Tavern Helper to draw that message again.
const TH_RENDER_EVENT = 'TH_REQUEST_RENDER_MESSAGE';
const REDRAW_DELAY = 150;
const redrawn = new Set();
/** Code blocks already reported; Tavern Helper may leave some alone on purpose (render depth). */
const requested = new WeakSet();
let redrawTimer;

// Same test Tavern Helper uses to recognise a card.
const isCard = (pre) => ['html>', '<head>', '<body'].some(tag => pre.textContent.includes(tag));

function restoreCards() {
    redrawTimer = undefined;
    const { chat, eventSource } = SillyTavern.getContext();
    const generating = !!document.body.dataset.generating;
    for (const textElement of redrawn) {
        if (!textElement.isConnected) continue;
        const messageId = Number(textElement.closest('.mes')?.getAttribute('mesid'));
        // A reply still being written gets its normal render event when it ends.
        if (generating && messageId === chat.length - 1) continue;
        const cards = [...textElement.querySelectorAll('pre')]
            .filter(pre => !requested.has(pre) && !pre.closest('.TH-render') && isCard(pre));
        if (!cards.length) continue;
        cards.forEach(pre => requested.add(pre));
        eventSource.emit(TH_RENDER_EVENT, messageId);
    }
    redrawn.clear();
}

function watchRedraws(chatElement) {
    new MutationObserver((records) => {
        if (!getSettings().restoreCards) return;
        for (const { target } of records) {
            if (target.classList?.contains('mes_text')) redrawn.add(target);
        }
        if (redrawn.size && !redrawTimer) redrawTimer = setTimeout(restoreCards, REDRAW_DELAY);
    }).observe(chatElement, { childList: true, subtree: true });
}

function closeAll(within = '#chat') {
    document.querySelectorAll(`${within} .${PEEK_CLASS}`).forEach(el => el.remove());
}

function applyFontSize() {
    document.documentElement.style.setProperty('--sop-font-size', `${getSettings().fontSize}%`);
}

function createSettingsUI() {
    const html = `
    <div id="${MODULE_NAME}_settings" class="extension_settings">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>원문 펼치기</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <small>번역된 문단을 누르면 원문이 펼쳐지고, 다시 누르면 접힙니다.</small>
                <label class="checkbox_label">
                    <input id="${MODULE_NAME}_enabled" type="checkbox" />
                    <span>사용</span>
                </label>
                <label class="checkbox_label">
                    <input id="${MODULE_NAME}_user" type="checkbox" />
                    <span>내 메시지에도 적용 (AI에 전달된 글 보기)</span>
                </label>
                <label class="checkbox_label">
                    <input id="${MODULE_NAME}_cards" type="checkbox" />
                    <span>번역 후 태번헬퍼 꾸밈 화면 복구</span>
                </label>
                <label for="${MODULE_NAME}_size">원문 글자 크기 (<span id="${MODULE_NAME}_size_value"></span>%)</label>
                <input id="${MODULE_NAME}_size" type="range" min="70" max="120" step="5" />
            </div>
        </div>
    </div>`;
    const parent = document.getElementById('extensions_settings2') ?? document.getElementById('extensions_settings');
    parent.insertAdjacentHTML('beforeend', html);

    const byId = (suffix) => document.getElementById(`${MODULE_NAME}_${suffix}`);
    const save = (key, value) => {
        getSettings()[key] = value;
        SillyTavern.getContext().saveSettingsDebounced();
    };
    const settings = getSettings();

    byId('enabled').checked = settings.enabled;
    byId('enabled').addEventListener('change', (e) => {
        save('enabled', e.target.checked);
        if (!e.target.checked) closeAll();
    });

    byId('user').checked = settings.userMessages;
    byId('user').addEventListener('change', (e) => {
        save('userMessages', e.target.checked);
        if (!e.target.checked) closeAll('#chat .mes[is_user="true"]');
    });

    byId('cards').checked = settings.restoreCards;
    byId('cards').addEventListener('change', (e) => save('restoreCards', e.target.checked));

    byId('size').value = settings.fontSize;
    byId('size_value').textContent = settings.fontSize;
    byId('size').addEventListener('input', (e) => {
        save('fontSize', Number(e.target.value));
        byId('size_value').textContent = e.target.value;
        applyFontSize();
    });
}

(function init() {
    createSettingsUI();
    applyFontSize();
    // Listeners on the whole chat, not on each message: cost does not grow with chat length.
    const chatElement = document.getElementById('chat');
    chatElement.addEventListener('click', onChatClick);
    chatElement.addEventListener('mousemove', onChatHover, { passive: true });
    chatElement.addEventListener('mouseleave', clearHover);
    watchRedraws(chatElement);
    console.log(`[${MODULE_NAME}] Loaded`);
})();
