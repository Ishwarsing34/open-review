export interface TreeFile {
    path: string;
    /** Git blob SHA: changes exactly when the content changes. */
    sha: string;
    size?: number;
}

export interface KnownFile {
    id: string;
    path: string;
    hash: string;
    status: string;
}

export interface SyncPlan {
    /** New files, changed files, and files whose last attempt failed. */
    index: TreeFile[];
    /** Records whose path is gone from the tree (deleted, renamed away, or now excluded). */
    remove: KnownFile[];
    unchanged: number;
}

/** Compares the branch's tree with what is indexed. No file content is needed. */
export function planSync(tree: TreeFile[], known: KnownFile[]): SyncPlan {
    const byPath = new Map(known.map((k) => [k.path, k]));
    const inTree = new Set<string>();
    const index: TreeFile[] = [];
    let unchanged = 0;
    for (const file of tree) {
        inTree.add(file.path);
        const k = byPath.get(file.path);
        if (k && k.status === 'indexed' && k.hash === file.sha) unchanged++;
        else index.push(file);
    }
    return { index, remove: known.filter((k) => !inTree.has(k.path)), unchanged };
}
