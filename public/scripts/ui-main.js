// Selector shortcuts
const $ = query => document.getElementById(query);
const $$ = query => document.querySelector(query);

// Event listener shortcuts
class Events {
    static fire(type, detail = {}) {
        window.dispatchEvent(new CustomEvent(type, { detail: detail }));
    }

    static on(type, callback, options) {
        return window.addEventListener(type, callback, options);
    }

    static off(type, callback, options) {
        return window.removeEventListener(type, callback, options);
    }
}

// UIs needed on start
class ThemeUI {

    constructor() {
        this.$themeAutoBtn = document.getElementById('theme-auto');
        this.$themeLightBtn = document.getElementById('theme-light');
        this.$themeDarkBtn = document.getElementById('theme-dark');

        let currentTheme = this.getCurrentTheme();
        if (currentTheme === 'dark') {
            this.setModeToDark();
        } else if (currentTheme === 'light') {
            this.setModeToLight();
        }

        this.$themeAutoBtn.addEventListener('click', () => this.setModeToAuto());
        this.$themeLightBtn.addEventListener('click', () => this.setModeToLight());
        this.$themeDarkBtn.addEventListener('click', () => this.setModeToDark());
    }

    getCurrentTheme() {
        return localStorage.getItem('theme');
    }

    setCurrentTheme(theme) {
        localStorage.setItem('theme', theme);
    }

    updateThemeSelection(theme) {
        for (const [name, button] of [['auto', this.$themeAutoBtn], ['light', this.$themeLightBtn], ['dark', this.$themeDarkBtn]]) {
            button.classList.toggle('selected', name === theme);
            button.setAttribute('aria-pressed', String(name === theme));
        }
    }

    setModeToDark() {
        document.body.classList.remove('light-theme');
        document.body.classList.add('dark-theme');

        this.setCurrentTheme('dark');

        this.updateThemeSelection('dark');
    }

    setModeToLight() {
        document.body.classList.remove('dark-theme');
        document.body.classList.add('light-theme');

        this.setCurrentTheme('light');

        this.updateThemeSelection('light');
    }

    setModeToAuto() {
        document.body.classList.remove('dark-theme');
        document.body.classList.remove('light-theme');
        localStorage.removeItem('theme');

        this.updateThemeSelection('auto');
    }
}

const workspaceDeviceCode = (() => {
    const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
    const code = Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => alphabet[byte % alphabet.length]).join('');
    try {
        const saved = localStorage.getItem('workspace_device_code');
        if (/^[2-9A-HJ-NP-Z]{6}$/.test(saved)) return saved;
        localStorage.setItem('workspace_device_code', code);
    } catch (error) {
        console.warn('Could not store the device code.', error);
    }
    return code;
})();

class HeaderUI {
    constructor() {
        this.$header = $$('.workspace-sidebar');
        const settings = $('workspace-settings');
        const status = $('discovery-status');
        const setStatus = state => status.dataset.state = state;

        Events.on('ws-connected', () => setStatus('connected'));
        Events.on('ws-disconnected', () => setStatus(navigator.onLine ? 'connecting' : 'offline'));
        Events.on('offline', () => setStatus('offline'));
        Events.on('online', () => setStatus('connecting'));
        if (!navigator.onLine) setStatus('offline');

        document.addEventListener('click', event => {
            const launchesSettingsAction = event.target.closest('.settings-panel > button, .settings-panel > a');
            if (!settings.contains(event.target) || launchesSettingsAction) settings.open = false;
        });
        settings.addEventListener('keydown', event => {
            if (event.key === 'Escape' && settings.open) {
                settings.open = false;
                settings.querySelector('summary').focus();
            }
        });
    }

    async fadeIn() {
        this.$header.classList.remove('opacity-0');
    }
}

class CenterUI {
    async fadeIn() {
        $('center').classList.remove('opacity-0');
    }
}

class FooterUI {
    static displayNameKey = 'edited_display_name';

    constructor() {
        this.$footer = $$('footer');
        this.$displayName = $('display-name');
        $('local-device-code').textContent = workspaceDeviceCode;
        $('edit-display-name').addEventListener('click', () => this.$displayName.focus());

        this.$displayName.addEventListener('keydown', e => this._onKeyDownDisplayName(e));
        this.$displayName.addEventListener('focus', e => this._onFocusDisplayName(e));
        this.$displayName.addEventListener('blur', e => this._onBlurDisplayName(e));

        Events.on('display-name', e => this._onDisplayName(e.detail.displayName));
        Events.on('self-display-name-changed', e => this._insertDisplayName(e.detail));
    }

    async showLoading() {
        this.$displayName.setAttribute('placeholder', this.$displayName.dataset.placeholder);
        this._insertDisplayName(this._cachedDisplayName() ?? '');
    }

    async fadeIn() {
        this.$footer.classList.remove('opacity-0');
    }

    async _loadSavedDisplayName() {
        const displayNameSaved = await this._getSavedDisplayName();

        if (!displayNameSaved) return;

        console.log("Retrieved edited display name:", displayNameSaved)
        Events.fire('self-display-name-changed', displayNameSaved);
    }

    async _onDisplayName(displayNameServer) {
        this.$displayName.setAttribute('placeholder', displayNameServer);
        await this._loadSavedDisplayName();
    }


    _insertDisplayName(displayName) {
        this.$displayName.textContent = displayName;
    }

    _onKeyDownDisplayName(e) {
        if (e.isComposing || e.keyCode === 229) return;

        if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            e.target.blur();
        }
    }

    _onFocusDisplayName(e) {
        if (!e.target.innerText) {
            // Fix z-position of cursor when div is completely empty (Firefox only)
            e.target.innerText = "\n";

            // On Chromium based browsers the cursor position is lost when adding sth. to the focused node. This adds it back.
            let sel = window.getSelection();
            sel.collapse(e.target.lastChild);
        }
    }

    _onBlurDisplayName(e) {
        window.getSelection().removeAllRanges();
        this._saveDisplayName(e.target.innerText.replace(/[\r\n]+/g, ' ').trim());
    }

    async _saveDisplayName(newDisplayName) {
        this._insertDisplayName(newDisplayName);
        const key = FooterUI.displayNameKey;
        let savedLocally = true;
        try {
            if (newDisplayName === (localStorage.getItem(key) ?? '')) return;
            // Keep an empty value after a reset so an older IndexedDB name is not restored.
            localStorage.setItem(key, newDisplayName);
        } catch (error) {
            try {
                await PersistentStorage.set(key, newDisplayName);
            } catch (storageError) {
                savedLocally = false;
            }
        }

        const message = !savedLocally ? 'display-name-changed-temporarily'
            : newDisplayName ? 'display-name-changed-permanently' : 'display-name-random-again';
        Events.fire('notify-user', Localization.getTranslation('notifications.' + message));
        Events.fire('self-display-name-changed', newDisplayName);
        Events.fire('broadcast-send', {type: 'self-display-name-changed', detail: newDisplayName});
    }

    _cachedDisplayName() {
        try {
            return localStorage.getItem(FooterUI.displayNameKey);
        } catch (error) {
            return null;
        }
    }

    async _getSavedDisplayName() {
        const cached = this._cachedDisplayName();
        if (cached !== null) return cached;

        const key = FooterUI.displayNameKey;
        const legacyName = await PersistentStorage.get(key).catch(() => '') ?? '';
        const latest = this._cachedDisplayName();
        if (latest !== null) return latest;

        if (legacyName) {
            try {
                localStorage.setItem(key, legacyName);
            } catch (error) {
                // IndexedDB can still supply the name on the next visit.
            }
        }
        return legacyName;
    }
}
