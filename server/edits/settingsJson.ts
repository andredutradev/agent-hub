export class SettingsInvalid extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingsInvalid';
  }
}

/** Toggle enabledPlugins[pluginId] in a Claude settings.json text. Key order is kept. */
export function setClaudePluginEnabled(text: string, pluginId: string, enabled: boolean): string {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new SettingsInvalid(`settings.json inválido: ${(e as Error).message}`);
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new SettingsInvalid('settings.json inválido: a raiz não é um objeto');
  }
  const root = data as Record<string, unknown>;
  const current = root.enabledPlugins;
  if (current === undefined) {
    root.enabledPlugins = { [pluginId]: enabled };
  } else if (typeof current === 'object' && current !== null && !Array.isArray(current)) {
    (current as Record<string, unknown>)[pluginId] = enabled;
  } else {
    throw new SettingsInvalid('settings.json inválido: enabledPlugins não é um objeto');
  }
  return JSON.stringify(root, null, 2) + '\n';
}
