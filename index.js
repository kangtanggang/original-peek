// Tap a translated paragraph to unfold its original text.
// Reads message.mes and message.extra.display_text only; chat data is never changed.
import { alignParagraphs } from './align.js';

const MODULE_NAME = 'st_original_peek';
const PEEK_CLASS = 'sop-original';
const OPEN_CLASS = 'sop-open';

const BLOCKS = 'p, li, blockquote, h1, h2, h3, h4, h5, h6';
// Status windows, tables and folds: their text is not story paragraphs.
const WIDGETS = 'details, table, pre, div[class], div[style]';
// Anything with a click behaviour of its own.
const INTERACTIVE = 'a, button, input, textarea, select, label, summary, img, video, audio, iframe, '
    + 'code, pre, [onclick], [role="button"], [contenteditable="true"], .menu_button';

const defaultSettings = Object.freeze({
    enabled: true,
    userMessages: true,
    fontSize: 90,
});

/** Pairing per rendered message; entries vanish together with the element. */
const cache = new WeakMap();

function getSettings() {
    const { extensionSettings } = SillyTavern.getContext();
    extensionSettings[MODULE_NAME] = { ...defaultSettings, ...extensionSettings[MODULE_NAME] };
    return extensionSettings[MODULE_NAME];
}

/** Copy of a block without nested blocks and without opened originals. */
function ownContent(block) {
    const copy = block.cloneNode(true);
    // .custom-rs-o: Rosetta puts the original next to each translated line
    copy.querySelectorAll(`${BLOCKS}, ul, ol, style, .${PEEK_CLASS}, .custom-rs-o`).forEach(el => el.remove());
    return copy;
}

const cleanText = (el) => el.textContent.replace(/\s+/g, ' ').trim();

function kindOf(el) {
    if (/^H\d$/.test(el.tagName)) return 'h';
    if (el.tagName === 'LI') return 'li';
    return el.closest('blockquote') ? 'quote' : 'p';
}

function collectBlocks(root) {
    const all = [];
    for (const el of root.querySelectorAll(BLOCKS)) {
        if (el.closest(`.${PEEK_CLASS}`)) continue;
        const text = cleanText(ownContent(el));
        if (!text) continue;
        const widget = el.closest(WIDGETS);
        all.push({ el, text, kind: kindOf(el), inWidget: !!widget && widget !== root && root.contains(widget) });
    }
    const story = all.filter(b => !b.inWidget);
    // Some cards wrap the whole reply in a styled box; then use what is inside it.
    return story.length ? story : all;
}

function renderOriginal(message, messageId) {
    const { messageFormatting, substituteParams } = SillyTavern.getContext();
    const text = substituteParams(message.mes, undefined, message.name);
    const template = document.createElement('template'); // inert: loads no images, runs nothing
    template.innerHTML = messageFormatting(text, message.name, message.is_system, message.is_user, messageId, {}, false);
    const root = document.createElement('div');
    root.append(template.content);
    return root;
}

function getPairing(textElement, message, messageId) {
    const shown = message.extra.display_text;
    const cached = cache.get(textElement);
    if (cached && cached.mes === message.mes && cached.shown === shown && cached.blocks[0]?.el.isConnected) {
        return cached;
    }
    const blocks = collectBlocks(textElement);
    const originals = collectBlocks(renderOriginal(message, messageId));
    const pairing = { mes: message.mes, shown, blocks, originals, map: alignParagraphs(blocks, originals) };
    cache.set(textElement, pairing);
    return pairing;
}

function buildPeek(originals, label) {
    const peek = document.createElement('div');
    peek.className = PEEK_CLASS;
    if (label) {
        const caption = document.createElement('div');
        caption.className = 'sop-label';
        caption.textContent = label;
        peek.append(caption);
    }
    for (const { el } of originals) {
        const line = document.createElement('div');
        line.className = 'sop-line';
        line.append(...ownContent(el).childNodes);
        peek.append(line);
    }
    return peek;
}

function toggle(textElement, block, message, messageId) {
    const inside = block.tagName === 'LI' || block.tagName === 'BLOCKQUOTE';
    const existing = inside ? block.querySelector(`:scope > .${PEEK_CLASS}`) : block.nextElementSibling;
    if (existing?.classList.contains(PEEK_CLASS)) {
        existing.remove();
        block.classList.remove(OPEN_CLASS);
        return;
    }

    const { blocks, originals, map } = getPairing(textElement, message, messageId);
    const index = blocks.findIndex(b => b.el === block);
    if (index < 0 || !originals.length) return;

    const matched = map[index];
    const chosen = matched ? matched.map(i => originals[i]) : originals;
    // Nothing to add when the original is already on screen (e.g. toggled by the translator).
    if (chosen.map(o => o.text).join(' ') === blocks[index].text) return;

    const peek = buildPeek(chosen, matched ? '' : '메시지 원문 전체');
    if (inside) block.append(peek);
    else block.after(peek);
    block.classList.add(OPEN_CLASS);
}

function onChatClick(event) {
    const settings = getSettings();
    if (!settings.enabled || event.defaultPrevented || !(event.target instanceof Element)) return;

    const textElement = event.target.closest('.mes_text');
    const block = event.target.closest(BLOCKS);
    if (!textElement || !block || !textElement.contains(block)) return;
    if (event.target.closest(`.${PEEK_CLASS}`)) return;

    const interactive = event.target.closest(INTERACTIVE);
    if (interactive && textElement.contains(interactive)) return;
    if (!window.getSelection()?.isCollapsed) return;

    const messageElement = textElement.closest('.mes');
    // Message picking mode (delete): the click selects the message.
    if (messageElement?.querySelector('.del_checkbox')?.offsetParent) return;

    const messageId = Number(messageElement?.getAttribute('mesid'));
    const message = SillyTavern.getContext().chat[messageId];
    const shown = message?.extra?.display_text;
    if (typeof shown !== 'string' || !shown || shown === message.mes) return;
    if (message.is_user && !settings.userMessages) return;

    toggle(textElement, block, message, messageId);
}

function closeAll() {
    document.querySelectorAll(`#chat .${PEEK_CLASS}`).forEach(el => el.remove());
    document.querySelectorAll(`#chat .${OPEN_CLASS}`).forEach(el => el.classList.remove(OPEN_CLASS));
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
    byId('user').addEventListener('change', (e) => save('userMessages', e.target.checked));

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
    // One listener for the whole chat: cost does not grow with chat length.
    document.getElementById('chat').addEventListener('click', onChatClick);
    console.log(`[${MODULE_NAME}] Loaded`);
})();
