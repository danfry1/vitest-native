// The library's own source: it imports expo, which it lists only as a peer.
import { isRunningInExpoGo } from "expo";

export const inExpoGo = (): boolean => isRunningInExpoGo();
