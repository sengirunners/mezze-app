import { createContext, use } from "react";

/** Docked Settings' page, for upstream code that reads the settings page from the URL. */
export const ZmDockedSettingsPath = createContext<string | null>(null);
export const useZmDockedSettingsPath = () => use(ZmDockedSettingsPath);
