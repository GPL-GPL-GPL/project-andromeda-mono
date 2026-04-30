/**
 * Barrel for the Phase 1/3/6 IPC surface. Re-exports channel constants,
 * request/response types, and `*PreloadApi` interfaces so renderer + main +
 * preload all import from a single module.
 */

export * from "@andromeda/shared/ipc/catalogChannels";
export * from "@andromeda/shared/ipc/executionActivityChannels";
export * from "@andromeda/shared/ipc/executionRunChannels";
export * from "@andromeda/shared/ipc/missionChannels";
export * from "@andromeda/shared/ipc/usageChannels";
