export declare const EMBEDDING_DIM: number;
export declare function getRelevantContext(query: string): Promise<any>;
export declare function askDas(userQuery: string, onChunk?: (chunk: string) => void): Promise<string>;
export declare function tokenizeText(text?: string): string[];
export declare function computeEmbedding384(text?: string): number[];
export declare function cosineSimilarity(a: number[], b: number[]): number;
export declare function getIndexedKnowledgeStore(): any[];
export declare function semanticSearchSync(query?: string, profile?: any, topK?: number): any[];
export declare const getCareerAgentResponse: (userMessage: string, history?: any[], profile?: any, honorific?: string) => string;

