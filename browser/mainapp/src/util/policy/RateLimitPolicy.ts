import { CancellationToken } from "../CancellationTokenSource";
import { Mutex } from "../Mutex";
import { TaskUtils } from "../TaskUtils";
import { IPolicy } from "./IPolicy";

export class RateLimitPolicy implements IPolicy {
    constructor(
        private readonly minSeparationMs: number) {
    }

    readonly _mutex: Mutex = new Mutex();
    _canRunAt: number = 0;

    async executeAsync<T>(func: () => Promise<T>, cancellationToken: CancellationToken): Promise<T> {
        return await this._mutex.executeWhileHeldAsync(async () => {
            const now = new Date().getTime();
            if (now < this._canRunAt) {
                const diff = this._canRunAt - now;
                await TaskUtils.delay(diff, cancellationToken);
            }

            const result = await func();
            
            this._canRunAt += (new Date().getTime()) + this.minSeparationMs;
            return result;
        }, cancellationToken);
    }
}