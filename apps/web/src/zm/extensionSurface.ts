// Apart from rightPanelExtensions so core modules (rightPanelStore) don't load every surface.
export type ExtensionSurface = {
  id: `ext:${string}`;
  kind: "extension";
  extensionId: string;
};

export const extensionSurface = (extensionId: string): ExtensionSurface => ({
  id: `ext:${extensionId}`,
  kind: "extension",
  extensionId,
});

/** A tab per record (one issue): opened by another surface, keyed after the first "/". */
export const keyedExtensionId = (extensionId: string, key: string) => `${extensionId}/${key}`;
