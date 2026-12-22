import { CancellationToken, CancellationTokenSource } from "./CancellationTokenSource";
import { asDisposable, IDisposable } from "./Disposable";
import { PromiseSource } from "./PromiseSource";
import { Scheduler } from "./Scheduler";

export class TaskUtils {
    static async waitForCancel(cancellationToken: CancellationToken): Promise<void> {
        const ps = new PromiseSource<void>();
        using creg = cancellationToken.register(() => {
            ps.trySetCancelled(cancellationToken);
        });
        await ps.promise;
    }

    private static SYM_CANCELLABLEAWAITSET = Symbol();
    static async cancellableAwait<T>(promise: Promise<T>, cancellationToken: CancellationToken): Promise<T> {
        const paa = promise as any;
        if (!paa[this.SYM_CANCELLABLEAWAITSET]) {
            paa[this.SYM_CANCELLABLEAWAITSET] = new Set<PromiseSource<T>>();
        }
        
        const caset = paa[this.SYM_CANCELLABLEAWAITSET] as Set<PromiseSource<T>>;
        const ps = new PromiseSource<T>();
        caset.add(ps);
        try {
            using cancelReg = cancellationToken.register(() => {
                ps.trySetCancelled(cancellationToken);
            });

            const result = await ps.promise;
            return result;
        }
        finally {
            caset.delete(ps);
        }
    }

    static async whenAny(...promises: Promise<any>[]): Promise<Promise<any>> {
        using cts = new CancellationTokenSource();
        try {
            const ps = new PromiseSource<Promise<any>>();

            for (let p of promises) {
                TaskUtils.cancellableAwait(p, cts.token)
                    .then(v => { ps.tryResolve(p); })
                    .catch(reason => { ps.tryResolve(p); });
            }

            const res = await ps.promise;
            return res;
        }
        finally {
            cts.cancel();
        }
    }

    static async whenAll(...promises: Promise<any>[]): Promise<void> {
        for (let p of promises) {
            try { await p; } catch { }
        }
    }

    static delay(ms: number, cancellationToken?: CancellationToken) {
        if (ms == -1) { 
            return TaskUtils.waitForCancel(cancellationToken ?? CancellationToken.NONE); 
        }

        const ps = new PromiseSource<void>();
        let resolved = false;

        if (cancellationToken?.isCancellationRequested) {
            ps.reject("cancelled");
            return ps.promise;
        }

        let timeoutHandle: IDisposable;
        if (ms > 0) {
            const thNum = Scheduler.scheduleNamedCallback("TaskUtils.delay", ms, () => {
                if (!resolved) {
                    resolved = true;
                    ps.tryResolve();
                }
            });
            timeoutHandle = asDisposable(() => thNum.dispose());
        }
        else {
            timeoutHandle = Scheduler.scheduleNamedCallback("TaskUtils.delay", ["idle", 250], () => {
                if (!resolved) {
                    resolved = true;
                    ps.tryResolve();
                }
            });
        }

        const cancelReg: (IDisposable | null) = (cancellationToken != null && cancellationToken != CancellationToken.NONE) 
            ? cancellationToken.register(() => {
                if (!resolved) {
                    resolved = true;
                    timeoutHandle.dispose();
                    ps.trySetCancelled(cancellationToken);
                }
            }) : null;

        ps.promise.then(
            () => { cancelReg?.dispose(); },
            () => { cancelReg?.dispose(); });
        
        return ps.promise;
    }
}