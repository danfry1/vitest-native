/** Whether `file` is an absolute, normalized `node_modules` path, whose answer a worker holds. */
export declare const isHeldPath: (file: unknown) => boolean;
/** Hold answers from now on, for the rest of this test worker. */
export declare function holdForThisWorker(): void;
/** Drop the held answers inside the package of `file`, a held answer found gone. */
export declare function forgetHeldPackage(file: string): void;
/** Run `forget(gone)` whenever forgetHeldPackage drops a package. */
export declare function onForgetHeldPackage(
  forget: (gone: (path: string) => boolean) => void,
): void;
/** `fs.realpathSync(file)`, held for a test worker when `file` is a `node_modules` path. */
export declare function nodeRealpath(file: string): string;
/** `fs.realpathSync.native(file)`, held for a test worker when `file` is a `node_modules` path. */
export declare function nativeRealpath(file: string): string;
