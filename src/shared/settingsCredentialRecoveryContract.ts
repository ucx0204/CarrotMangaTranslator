import { z } from "zod";
import { defineIpcContract } from "./ipcContractCore";
import { AppSettingsSchema } from "./ipcSchemas";
import type { AppSettings } from "./settingsTypes";

const recoverSettingsCredentials = defineIpcContract<[true], AppSettings>({
  apiKey: "recoverSettingsCredentials",
  channel: "settings:recover-credentials",
  args: z.tuple([z.literal(true)]),
  result: AppSettingsSchema,
});

/** These entry points all read or replace the committed settings/credential pair. */
export const settingsStorageContracts = {
  getSettings: defineIpcContract<[], AppSettings>({
    apiKey: "getSettings",
    channel: "settings:get",
    args: z.tuple([]),
    result: AppSettingsSchema,
  }),
  saveSettings: defineIpcContract<[AppSettings], AppSettings>({
    apiKey: "saveSettings",
    channel: "settings:save",
    args: z.tuple([AppSettingsSchema]),
    result: AppSettingsSchema,
  }),
  resetSettings: defineIpcContract<[], AppSettings>({
    apiKey: "resetSettings",
    channel: "settings:reset",
    args: z.tuple([]),
    result: AppSettingsSchema,
  }),
  recoverSettingsCredentials,
  getDefaultSettings: defineIpcContract<[], AppSettings>({
    apiKey: "getDefaultSettings",
    channel: "settings:get-defaults",
    args: z.tuple([]),
    result: AppSettingsSchema,
  }),
};
