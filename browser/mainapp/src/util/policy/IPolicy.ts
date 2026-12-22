import { CancellationToken } from "../CancellationTokenSource";

export interface IPolicy {
    executeAsync<T>(func: () => Promise<T>, cancellationToken: CancellationToken): Promise<T>;
}