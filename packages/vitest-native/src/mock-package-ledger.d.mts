export interface PackageReport {
  name: string;
  viteFile: string;
  nodeFile: string;
  nodeEntry: string;
  requiredBy: string;
}

export interface MockPackageLedger {
  reports: PackageReport[];
  recordNode(file: string, parent: string | null): void;
  check(viteFiles: Iterable<string>): void;
}

export declare function installedPackageOf(
  file: string,
): { key: string; name: string; root: string } | null;

export declare function createMockPackageLedger(options?: {
  mode?: "warn" | "error";
  exempt?: (file: string) => boolean;
  warn?: (message: string) => void;
}): MockPackageLedger;

export declare function installMockPackageLedger(): MockPackageLedger;

export declare function viteEvaluatedFiles(): string[];
