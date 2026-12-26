// The settings revision check lives in lib/settingsRevCheck.ts, import-free, so the uplift steps (which may not import
// lib/db) share the one check with the server's writers. Re-exported here for the writers that import it from lib/db.
export {
    SETTINGS_REV_SELECT, nextSettingsRev, onlyAtSettingsRev, settingsBlobOf, settingsRevCheckOf,
    type SettingsRevCheck, type SettingsRevRow,
} from '../settingsRevCheck.js';
