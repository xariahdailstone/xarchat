import { FListAuthenticatedApi, ProfileInfo } from "../../fchat/api/FListApi";
import { CharacterName } from "../../shared/CharacterName";
import { ActiveLoginViewModel } from "../../viewmodel/ActiveLoginViewModel";
import { AppViewModel } from "../../viewmodel/AppViewModel";
import { CallbackSet } from "../CallbackSet";
import { CancellationToken, CancellationTokenSource } from "../CancellationTokenSource";
import { asDisposable, IDisposable, maybeDispose } from "../Disposable";
import { PromiseSource } from "../PromiseSource";
import { TaskUtils } from "../TaskUtils";
import { ManualResetEvent } from "../ManualResetEvent";
import { RateLimitPolicy } from "../policy/RateLimitPolicy";

export type ProfileLoadedHandler = (profileData: IProfileData) => any;

export type IProfileData = ProfileInfo;

export interface IProfileLoadManager {
    addProfileLoadRequestSource(source: IProfileLoadRequestSource): IDisposable;
    removeProfileLoadRequestSource(source: IProfileLoadRequestSource): void;

    addProfileLoadedHandler(handler: ProfileLoadedHandler): IDisposable;
    removeProfileLoadedHandler(handler: ProfileLoadedHandler): void;
}

export interface IProfileLoadRequestSource {
    readonly priority: number;

    getHighestPriorityProfileLoadRequest(): IProfileLoadRequestInfo | null;
    addStateChangedHandler(callback: () => any): IDisposable;
}

export interface IProfileLoadRequestInfo {
    readonly character: CharacterName;
    readonly priority: number;

    readonly onProfileLoadedCallback: ((profileData: IProfileData) => any) | null | undefined;
}

class ProfileLoadManager implements IProfileLoadManager, IDisposable {
    constructor(
        public readonly appViewModel: AppViewModel) {

        this.masterLoop(this._disposedCTS.token);
    }

    private readonly _requestSources: Set<IProfileLoadRequestSource> = new Set();
    private readonly _requestSourcesUpdated: ManualResetEvent = new ManualResetEvent();
    private readonly _profileLoadedCallbackSet: CallbackSet<ProfileLoadedHandler> = new CallbackSet("ProfileLoadManager.profileLoaded");

    private readonly _disposedCTS: CancellationTokenSource = new CancellationTokenSource();
    private _isDisposed = false;
    get isDisposed() { return this._isDisposed; }
    [Symbol.dispose](): void { this.dispose(); }
    dispose(): void {
        if (!this._isDisposed) {
            this._isDisposed = true;
            this._disposedCTS.cancel();
        }
    }

    addProfileLoadRequestSource(source: IProfileLoadRequestSource): IDisposable {
        this._requestSources.add(source);
        this._requestSourcesUpdated.set();
        return asDisposable(() => this.removeProfileLoadRequestSource(source));
    }

    removeProfileLoadRequestSource(source: IProfileLoadRequestSource): void {
        this._requestSources.delete(source);
        this._requestSourcesUpdated.set();
    }

    addProfileLoadedHandler(handler: ProfileLoadedHandler): IDisposable {
        return this._profileLoadedCallbackSet.add(handler);
    }
    removeProfileLoadedHandler(handler: ProfileLoadedHandler): void {
        this._profileLoadedCallbackSet.delete(handler);
    }

    private async masterLoop(cancellationToken: CancellationToken) {
        let curRunningWithLogin: ActiveLoginViewModel | null = null;
        let curRunningWithLoginDisposable: IDisposable | null = null;
        const setCurRunningLogin = (tlogin: ActiveLoginViewModel | null) => {
            if (tlogin != curRunningWithLogin) {
                maybeDispose(curRunningWithLoginDisposable);
                curRunningWithLoginDisposable = null;
            }
            curRunningWithLogin = tlogin;
            if (curRunningWithLogin) {
                const cts = new CancellationTokenSource();
                const p = this.masterLoopWithLogin(curRunningWithLogin, cts.token);
                curRunningWithLoginDisposable = asDisposable(() => {
                    cts.cancel();
                });
            }
        };

        try {
            while (true) {
                cancellationToken.throwIfCancellationRequested();
                setCurRunningLogin(this.appViewModel.logins[0] ?? null);

                const ps = new PromiseSource<void>();
                using cancelReg = cancellationToken.register(() => { ps.trySetCancelled(cancellationToken); });
                using collObs = this.appViewModel.logins.addCollectionObserver((entries) => { ps.tryResolve(); });
                await ps.promise;
            }
        }
        finally {
            setCurRunningLogin(null);
        }
    }

    private async masterLoopWithLogin(alvm: ActiveLoginViewModel, cancellationToken: CancellationToken) {
        const authApi = alvm.authenticatedApi;

        // TODO: should rate limit here, or in FListAuthenticatedApi?
        const rateLimiter = new RateLimitPolicy(1000);

        while (true) {
            cancellationToken.throwIfCancellationRequested();
            await rateLimiter.executeAsync(async () => {
                const plr = await this.getNextProfileToRequestAsync(cancellationToken);
                const pli = await this.performProfileLoadAsync(plr, authApi, cancellationToken);
                if (pli) {
                    try { this._profileLoadedCallbackSet.invoke(pli); } catch { }
                    if (plr.onProfileLoadedCallback) {
                        try { plr.onProfileLoadedCallback(pli); } catch { }
                    }
                }
            }, cancellationToken);
        }
    }

    private async performProfileLoadAsync(
        request: IProfileLoadRequestInfo,
        authApi: FListAuthenticatedApi,
        cancellationToken: CancellationToken): Promise<IProfileData | null> {

        while (true) {
            cancellationToken.throwIfCancellationRequested();
            try {
                const profInfo = await authApi.getCharacterProfileAsync(request.character, cancellationToken);
                return profInfo;
            }
            catch (e) {
                return null;
            }
        }
    }

    private async getNextProfileToRequestAsync(cancellationToken: CancellationToken): Promise<IProfileLoadRequestInfo> {
        cancellationToken.throwIfCancellationRequested();

        let highestPrioPLR: IProfileLoadRequestInfo | null = null;
        while (!highestPrioPLR) {
            for (let s of this._requestSources.values()) {
                const plr = s.getHighestPriorityProfileLoadRequest();
                if (plr) {
                    if (!highestPrioPLR || (highestPrioPLR.priority < plr.priority)) {
                        highestPrioPLR = plr;
                    }
                }
            }
            if (!highestPrioPLR) {
                const ps = new PromiseSource<void>();
                using cancelReg = cancellationToken.register(() => ps.trySetCancelled(cancellationToken));

                const sources = [...this._requestSources.values()];
                const sourceCleanups: IDisposable[] = [];
                try {
                    using ccts = CancellationTokenSource.createdLinkedSource(cancellationToken);

                    // hookup to state change handler of all sources
                    for (let s of sources) {
                        sourceCleanups.push(s.addStateChangedHandler(() => { ps.tryResolve(); }));
                    }

                    const rsuPromise = this._requestSourcesUpdated.waitAsync(ccts.token);

                    // wait for a state change
                    await TaskUtils.whenAny(ps.promise, rsuPromise);
                }
                finally {
                    // unhook from state change handler of all sources
                    asDisposable(...sourceCleanups).dispose();
                }
            }
        }

        return highestPrioPLR;
    }
}