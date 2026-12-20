import { Pinecone } from '@pinecone-database/pinecone';

export interface ChunkVector {
    id: string;
    values: number[];
    metadata: { repoId: string; branchId: string; path: string; startLine: number; endLine: number; chunkId: string };
}

export interface VectorStore {
    upsert(repoId: string, vectors: ChunkVector[]): Promise<void>;
    /** Deletes every vector of one file (ids are "<fileId>#<n>"). */
    deleteFile(repoId: string, fileId: string): Promise<void>;
    /** Deletes every vector of a repository (its namespace). */
    purgeRepo(repoId: string): Promise<void>;
}

export const vectorId = (fileId: string, chunkIndex: number) => `${fileId}#${chunkIndex}`;

const UPSERT_BATCH = 100;

/** Pinecone, one namespace per repository. Metadata stays small; chunk text lives in Postgres (FileChunk). */
export function createPineconeStore(): VectorStore {
    const apiKey = process.env.PINECONE_SECRET_KEY;
    if (!apiKey) throw new Error('PINECONE_SECRET_KEY must be set');
    const index = new Pinecone({ apiKey }).index(process.env.PINECONE_INDEX || 'code-review');
    const ns = (repoId: string) => index.namespace(repoId);
    const notFound = (e: unknown) => /not ?found|404/i.test(String((e as Error)?.message ?? e));

    return {
        async upsert(repoId, vectors) {
            for (let i = 0; i < vectors.length; i += UPSERT_BATCH) {
                await ns(repoId).upsert({ records: vectors.slice(i, i + UPSERT_BATCH) });
            }
        },
        async deleteFile(repoId, fileId) {
            let paginationToken: string | undefined;
            do {
                let page: Awaited<ReturnType<ReturnType<typeof ns>['listPaginated']>>;
                try {
                    page = await ns(repoId).listPaginated({
                        prefix: `${fileId}#`,
                        ...(paginationToken ? { paginationToken } : {}),
                    });
                } catch (e) {
                    if (notFound(e)) return;
                    throw e;
                }
                const ids = (page.vectors ?? []).map((v) => v.id).filter((id): id is string => Boolean(id));
                if (ids.length) await ns(repoId).deleteMany({ ids });
                paginationToken = page.pagination?.next;
            } while (paginationToken);
        },
        async purgeRepo(repoId) {
            try {
                await ns(repoId).deleteAll();
            } catch (e) {
                if (!notFound(e)) throw e;
            }
        },
    };
}
