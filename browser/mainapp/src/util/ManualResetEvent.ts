import { CancellationToken } from "./CancellationTokenSource";
import { PromiseSource } from "./PromiseSource";

export class ManualResetEvent {
    constructor() {
    }

    _isSet: boolean = false;
    readonly _onSetInvokes: Set<PromiseSource<void>> = new Set();

    set() {
        if (!this._isSet) {
            this._isSet = true;
            const invokes = [...this._onSetInvokes.values()];
            this._onSetInvokes.clear();
            for (let x of invokes) {
                x.tryResolve();
            }
        }
    }

    reset() {
        if (this._isSet) {
            this._isSet = false;
        }
    }

    async waitAsync(cancellationToken: CancellationToken) {
        cancellationToken.throwIfCancellationRequested();
        if (this._isSet) { return; }

        const ps = new PromiseSource<void>();
        this._onSetInvokes.add(ps);
        using cancelReg = cancellationToken.register(() => ps.trySetCancelled(cancellationToken));
        try {
            await ps.promise;
        }
        finally {
            this._onSetInvokes.delete(ps);
        }
    }
}