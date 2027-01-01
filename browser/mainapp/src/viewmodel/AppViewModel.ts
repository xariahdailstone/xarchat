import { ConfigSchema, ConfigSchemaDefinition, ConfigSchemaItemDefinition, ConfigSchemaItemDefinitionItem, ConfigSchemaScopeType, getConfigSchemaItemById } from "../configuration/ConfigSchemaItem.js";
import { FListApi } from "../fchat/api/FListApi.js";
import { HostInteropApi } from "../fchat/api/HostInteropApi.js";
import { AppSettings } from "../settings/AppSettings.js";
import { RawSavedWindowLocation } from "../settings/RawAppSettings.js";
import { ChannelName } from "../shared/ChannelName.js";
import { CharacterName } from "../shared/CharacterName.js";
import { ConfigBlock } from "../util/ConfigBlock.js";
import { asDisposable, IDisposable, tryDispose } from "../util/Disposable.js";
import { HostInterop, HostWindowState, LogMessageType } from "../util/hostinterop/HostInterop.js";
import { IdleDetection, IdleDetectionScreenState, IdleDetectionUserState } from "../util/IdleDetection.js";
import { Observable, ObservableValue, PropertyChangeEvent } from "../util/Observable.js";
import { ObservableBase, observableProperty } from "../util/ObservableBase.js";
import { Collection, CollectionChangeEvent, CollectionChangeType } from "../util/ObservableCollection.js";
import { ObservableExpression } from "../util/ObservableExpression.js";
import { PromiseSource } from "../util/PromiseSource.js";
import { StringUtils } from "../util/StringUtils.js";
import { URLUtils } from "../util/URLUtils.js";
import { UpdateCheckerClient, UpdateCheckerState } from "../util/UpdateCheckerClient.js";
import { BBCodeClickContext, BBCodeParseSink } from "../util/bbcode/BBCode.js";
import { StdObservableCollectionChangeType } from "../util/collections/ReadOnlyStdObservableCollection.js";
import { ActiveLoginViewModel } from "./ActiveLoginViewModel.js";
import { ChannelViewModel, IChannelStreamViewModel } from "./ChannelViewModel.js";
import { ChatChannelUserViewModel, ChatChannelViewModel } from "./ChatChannelViewModel.js";
import { ColorThemeViewModel } from "./ColorThemeViewModel.js";
import { DateFormatSpecifier, LocaleViewModel, TimeFormatSpecifier } from "./LocaleViewModel.js";
import { PMConvoChannelViewModel } from "./PMConvoChannelViewModel.js";
import { AboutViewModel } from "./dialogs/AboutViewModel.js";
import { AlertOptions, AlertViewModel } from "./dialogs/AlertViewModel.js";
import { AppInitializeViewModel } from "./dialogs/AppInitializeViewModel.js";
import { DialogButtonStyle, DialogViewModel } from "./dialogs/DialogViewModel.js";
import { PromptDisplayStyle, PromptForStringOptions, PromptForStringViewModel, PromptOptions, PromptViewModel } from "./dialogs/PromptViewModel.js";
import { SettingsDialogViewModel, SettingsLevel } from "./dialogs/SettingsDialogViewModel.js";
import { ContextMenuPopupViewModel } from "./popups/ContextMenuPopupViewModel.js";
import { PopupViewModel } from "./popups/PopupViewModel.js";
import { TooltipPopupViewModel } from "./popups/TooltipPopupViewModel.js";
import { UIZoomNotifyPopupViewModel } from "./popups/UIZoomNotifyPopupViewModel.js";
import { PlatformUtils } from "../util/PlatformUtils.js";
import { InAppToastsViewModel, ToastCloseReason, ToastInfo } from "./InAppToastsViewModel.js";
import { Scheduler } from "../util/Scheduler.js";
import { AccountsFriendsAndBookmarksViewModel } from "./AccountsFriendsAndBookmarksViewModel.js";
import { ObjectUniqueId } from "../util/ObjectUniqueId.js";
import { UpdateInfoDialogViewModel } from "./dialogs/UpdateInfoDialogViewModel.js";
import { DataCollectionOptInDialogViewModel } from "./dialogs/DataCollectionOptInDialogViewModel.js";
import { EIconFavoriteBlockViewModel } from "./EIconFavoriteBlockViewModel.js";
import { KeyCodes } from "../util/KeyCodes.js";

const MAX_SIMULTANEOUS_LOGINS = 5;

export class AppViewModel extends ObservableBase {
    constructor(configBlock: ConfigBlock) {
        super();

        this.configBlock = configBlock;
        this.colorTheme = new ColorThemeViewModel(this);

        this.bbcodeParseSink = new AppViewModelBBCodeSink(this);

        this.toasts = new InAppToastsViewModel(this);

        this.accountsFriendsAndBookmarks = new AccountsFriendsAndBookmarksViewModel(this);

        //this.flistApi = new FListApiImpl();
        this.flistApi = new HostInteropApi();

        this.eIconFavoriteBlockViewModel = new EIconFavoriteBlockViewModel(this);

        this.logins.addCollectionObserver(entries => {
            for (let entry of entries) {
                switch (entry.changeType) {
                    case StdObservableCollectionChangeType.ITEM_ADDED:
                        {
                            const item = entry.item;
                            const oePingCount = new ObservableExpression(
                                () => item.pingCount,
                                () => this.refreshPingMentionCount(),
                                () => this.refreshPingMentionCount()
                            );
                            const oeUnseenCount = new ObservableExpression(
                                () => item.unseenCount,
                                () => this.refreshPingMentionCount(),
                                () => this.refreshPingMentionCount()
                            );
                            (item as any)[this.SYM_LOGIN_PINGUNSEEN_OE] = asDisposable(oePingCount, oeUnseenCount);
                            this.refreshPingMentionCount();
                        }
                        break;
                    case StdObservableCollectionChangeType.ITEM_REMOVED:
                        {
                            const item = entry.item;
                            const oe = (entry.item as any)[this.SYM_LOGIN_PINGUNSEEN_OE];
                            delete (entry.item as any)[this.SYM_LOGIN_PINGUNSEEN_OE];
                            tryDispose(oe);

                            this.refreshPingMentionCount();

                            if (entry.item == this.currentlySelectedSession) {
                                this.currentlySelectedSession = this.logins[0] ?? null;
                            }
                            entry.item.dispose();
                        }
                        break;
                    case StdObservableCollectionChangeType.CLEARED:
                        break;
                }
            }
            if (this.logins.length == 0) {
                const initializeVM = new AppInitializeViewModel(this);
                const dlgShowPromise = this.showDialogAsync(initializeVM);
                initializeVM.runAsync(false);
            }
        });

        const updateAppBadge = () => {
            HostInterop.updateAppBadge(this.pingCount, this.unseenCount);
        }
        this.watchExpr(() => this.pingCount, () => updateAppBadge());
        this.watchExpr(() => this.unseenCount, () => updateAppBadge());

        const updateLoginIdleStates = () => {
            for (let login of this.logins.iterateValues()) {
                login.idleStateChanged();
            }
        };
        this.watchExpr(() => this.userState, () => updateLoginIdleStates());
        this.watchExpr(() => this.screenState, () => updateLoginIdleStates());

        this.watchExpr(() => this.configBlock.get("global.autoIdle"), () => this.updateAutoIdleSettings());
        this.watchExpr(() => this.configBlock.get("global.autoAway"), () => this.updateAutoIdleSettings());
        this.watchExpr(() => this.configBlock.get("global.idleAfterMinutes"), () => this.updateAutoIdleSettings());
        this.updateAutoIdleSettings();

        this.appWindowState = HostInterop.windowState;
        HostInterop.registerWindowStateChangeCallback((winState) => {
            this.appWindowState = winState;
        });

        HostInterop.addWindowCloseRequestHandler(() => {
            this.closeApplicationAsync({
                bypassPrompt: false
            });
        });

        (async () => {
            let previousState = UpdateCheckerState.Unknown;
            this._updateCheckerClient = await UpdateCheckerClient.createAsync(state => {
                this.updateCheckerState = state;
                this.updateCheckerStateChanged(previousState, state);
                previousState = state;
            });
        })();

        this._heldOEs.push(this.setupLocaleMonitoring());

        this.initializeDataCollectionOptIn();
    }

    private readonly _heldOEs: IDisposable[] = [];

    private watchExpr<T>(func: () => T, callback: (value: T | undefined) => void): IDisposable {
        const oe = new ObservableExpression(
            func,
            v => callback(v),
            () => callback(undefined)
        );
        this._heldOEs.push(oe);
        return asDisposable(() => {
            tryDispose(oe);
            const idx = this._heldOEs.indexOf(oe);
            if (idx != -1) {
                this._heldOEs.splice(idx, 1);
            }
        })
    }

    private readonly SYM_LOGIN_PINGUNSEEN_OE = Symbol();

    isInStartup: boolean = true;

    readonly colorTheme: ColorThemeViewModel;

    readonly bbcodeParseSink: BBCodeParseSink;

    private _updateCheckerClient: UpdateCheckerClient | null = null;

    readonly toasts: InAppToastsViewModel;

    readonly accountsFriendsAndBookmarks: AccountsFriendsAndBookmarksViewModel;

    readonly eIconFavoriteBlockViewModel: EIconFavoriteBlockViewModel;

    get blurEffectsEnabled() { return this.configBlock.get("global.enableBlurEffects"); }

    @observableProperty
    updateCheckerState: UpdateCheckerState = UpdateCheckerState.Unknown;

    private _updateToastAlreadyShown: boolean = false;

    private updateCheckerStateChanged(oldState: UpdateCheckerState, newState: UpdateCheckerState) {
        const oldStateIsUpdate = oldState == UpdateCheckerState.UpdateAvailable || oldState == UpdateCheckerState.UpdateAvailableRequired;
        const newStateIsUpdate = newState == UpdateCheckerState.UpdateAvailable || newState == UpdateCheckerState.UpdateAvailableRequired;
        if (!oldStateIsUpdate && newStateIsUpdate) {
            if (!this._updateToastAlreadyShown) {
                this._updateToastAlreadyShown = true;
                this.showUpdateAvailableToast();
            }
        }
    }

    private showUpdateAvailableToast() {
        const updateToastInfo: ToastInfo = {
            priority: 1,
            color: "black",
            backgroundColor: "yellow",
            canClose: true,
            title: "XarChat Update Available",
            description: "An update for XarChat is available.",
            buttons: [
                {
                    title: "Remind Me Later",
                    onClick: () => {
                        Scheduler.scheduleCallback(1000 * 60 * 60, () => {
                            this.showUpdateAvailableToast();
                        });
                        this.toasts.removeToast(updateToastInfo);
                    }
                },
                {
                    title: "Show",
                    onClick: () => {
                        this.launchUpdateUrlAsync();
                        this.toasts.removeToast(updateToastInfo);
                    }
                }
            ]
        };
        this.toasts.addNewToast(updateToastInfo);
    }

    async relaunchToApplyUpdateAsync() {
        await HostInterop.relaunchToApplyUpdateAsync();
    }

    async performLogFileImportAsync(onStatusUpdate: (msg: string) => any) {
        const importType = await this.promptAsync({
            title: "Log Import",
            message: "Use this tool to import logs into XarChat.  Please select what program you " +
                "want to import logs from.",
            promptDisplayStyle: PromptDisplayStyle.LargeSelections,
            closeBoxResult: null,
            buttons: [
                {
                    title: "XarChat",
                    description: "Import log entries from a XarChat log database",
                    resultValue: "xarchat",
                    shortcutKeyCode: KeyCodes.KEY_X,
                    style: DialogButtonStyle.NORMAL
                },
                {
                    title: "F-Chat 3.0",
                    description: "Import log entries from the official F-Chat 3.0 client application",
                    resultValue: "fchat3",
                    shortcutKeyCode: KeyCodes.KEY_F,
                    style: DialogButtonStyle.NORMAL
                },
                {
                    title: "Horizon",
                    description: "Import log entries from F-Chat Horizon",
                    resultValue: "horizon",
                    shortcutKeyCode: KeyCodes.KEY_H,
                    style: DialogButtonStyle.NORMAL
                },
                {
                    title: "Cancel",
                    description: "Do not import any logs",
                    resultValue: null,
                    shortcutKeyCode: KeyCodes.ESCAPE,
                    style: DialogButtonStyle.CANCEL
                }
            ]
        });
        if (!importType) { return; }
        return await HostInterop.performLogFileImportAsync(importType, onStatusUpdate);
    }

    @observableProperty
    initialized: boolean = false;

    @observableProperty
    statusMessage: string | null = null;

    zoomNotifyPopup: UIZoomNotifyPopupViewModel | null = null;

    get interfaceZoom(): number { return +(this.configBlock.get("uiZoom") ?? 1); }
    set interfaceZoom(value: number) {
        value = Math.round(value * 100) / 100;
        if (value != this.interfaceZoom) {
            this.configBlock.set("uiZoom", value);

            if (this.zoomNotifyPopup == null) {
                this.zoomNotifyPopup = new UIZoomNotifyPopupViewModel(this);    
                this.zoomNotifyPopup.show();
            }
            this.zoomNotifyPopup.message = `Zoom level changed to ${Math.round(value * 100)}%`;
        }
    }

    readonly configBlock: ConfigBlock;

    flistApi: FListApi;

    private _appSettings!: AppSettings;
    get appSettings() { return this._appSettings; }
    set appSettings(value) {
        this._appSettings = value;
    }

    @observableProperty
    appWindowState: HostWindowState;

    @observableProperty
    locale: LocaleViewModel = LocaleViewModel.default;

    setupLocaleMonitoring(): IDisposable {
        const setDefaultLocale = () => {
            this.locale = LocaleViewModel.default;
        };

        const oe = new ObservableExpression(
            () => [ this.configBlock.get("global.locale.dateFormat"), this.configBlock.get("global.locale.timeFormat") ],
            (v) => {
                if (v) {
                    const dateFormat = v[0];
                    const timeFormat = v[1];

                    let dateFormatFunc: (d: Date, format: DateFormatSpecifier) => string;
                    let timeFormatFunc: (d: Date, format: TimeFormatSpecifier) => string;

                    switch (dateFormat) {
                        case "mdyyyy":
                            dateFormatFunc = (d: Date, format: DateFormatSpecifier) => {
                                const mm = d.getMonth() + 1;
                                const dd = d.getDate();
                                const yy = d.getFullYear();
                                return `${mm}/${dd}/${yy}`;
                            };
                            break;
                        case "mmddyyyy":
                            dateFormatFunc = (d: Date, format: DateFormatSpecifier) => {
                                const mm = StringUtils.makeTwoDigitString(d.getMonth() + 1);
                                const dd = StringUtils.makeTwoDigitString(d.getDate());
                                const yy = d.getFullYear();
                                return `${mm}/${dd}/${yy}`;
                            };
                            break;
                        case "dmyyyy":
                            dateFormatFunc = (d: Date, format: DateFormatSpecifier) => {
                                const mm = d.getMonth() + 1;
                                const dd = d.getDate();
                                const yy = d.getFullYear();
                                return `${dd}/${mm}/${yy}`;
                            };
                            break;
                        case "ddmmyyyy":
                            dateFormatFunc = (d: Date, format: DateFormatSpecifier) => {
                                const mm = StringUtils.makeTwoDigitString(d.getMonth() + 1);
                                const dd = StringUtils.makeTwoDigitString(d.getDate());
                                const yy = d.getFullYear();
                                return `${dd}/${mm}/${yy}`;
                            };
                            break;
                        case "yyyymmdd":
                            dateFormatFunc = (d: Date, format: DateFormatSpecifier) => {
                                const mm = StringUtils.makeTwoDigitString(d.getMonth() + 1);
                                const dd = StringUtils.makeTwoDigitString(d.getDate());
                                const yy = d.getFullYear();
                                return `${yy}/${mm}/${dd}`;
                            };
                            break;
                        default:
                        case "default":
                            dateFormatFunc = LocaleViewModel.defaultConvertDate;
                            break;
                    }

                    switch (timeFormat) {
                        case "12h":
                            timeFormatFunc = (d: Date, format: TimeFormatSpecifier) => {
                                return new Intl.DateTimeFormat(undefined, { timeStyle: format, hourCycle: "h12" }).format(d);
                            };
                            break;
                        case "24h":
                            timeFormatFunc = (d: Date, format: TimeFormatSpecifier) => {
                                return new Intl.DateTimeFormat(undefined, { timeStyle: format, hourCycle: "h23" }).format(d);
                            };
                            break;
                        default:
                        case "default":
                            timeFormatFunc = LocaleViewModel.defaultConvertTime;
                            break;
                    }

                    this.locale = new LocaleViewModel({ convertDate: dateFormatFunc, convertTime: timeFormatFunc });
                }
                else {
                    setDefaultLocale();
                }
            },
            (err) => {
                setDefaultLocale();
            }
        );
        return oe;
    }

    @observableProperty
    get showTitlebar(): boolean {
        return HostInterop.useWebTitlebar;
    }

    @observableProperty
    get windowTitle(): string { return (this.configBlock.get("AppTitle") ?? "XarChat").toString(); }

    @observableProperty
    readonly dialogs: Collection<DialogViewModel<any>> = new Collection();

    @observableProperty
    readonly popups: Collection<PopupViewModel> = new Collection();

    @observableProperty
    leftBarWidth: number = 255;

    @observableProperty
    readonly logins: Collection<ActiveLoginViewModel> = new Collection<ActiveLoginViewModel>();

    @observableProperty
    get canLoginMore(): boolean { return this.logins.length < MAX_SIMULTANEOUS_LOGINS; }

    private _currentlySelectedSession: (ActiveLoginViewModel | null) = null;
    @observableProperty
    get currentlySelectedSession() { return this._currentlySelectedSession; }
    set currentlySelectedSession(value) {
        if (value !== this._currentlySelectedSession) {
            if (this._currentlySelectedSession) {
                this._currentlySelectedSession.isSelectedSession = false;
                this._currentlySelectedSession.isActiveSession = false;
            }
            this._currentlySelectedSession = value;
            if (this._currentlySelectedSession) {
                this._currentlySelectedSession.isSelectedSession = true;
                this._currentlySelectedSession.isActiveSession = this.isWindowActive;
            }
        }
    }

    private _isWindowActive: ObservableValue<boolean> = new ObservableValue<boolean>(true);
    get isWindowActive() { return this._isWindowActive.value; }
    set isWindowActive(value) {
        if (value !== this._isWindowActive.value) {
            //this.logger.logDebug("isWindowActive", value);
            this._isWindowActive.value = value;
            if (this.currentlySelectedSession) {
                this.currentlySelectedSession.isActiveSession = this.isWindowActive;
            }
        }
    }

    collapseAds: boolean = true;
    collapseHeight: number = 40;

    private readonly _unseenCount: ObservableValue<number> = new ObservableValue(0);
    private readonly _pingCount: ObservableValue<number> = new ObservableValue(0);

    get unseenCount() { return this._unseenCount.value; }
    get hasUnseenMessages() { return Observable.calculate("AppViewModel.hasUnseenMessages", () => this._unseenCount.value > 0); }

    get pingCount() { return this._pingCount.value; }
    get hasPings() { return Observable.calculate("AppViewModel.hasPings", () => this._pingCount.value > 0); }

    private refreshPingMentionCount() {
        let unseenTotal = 0;
        let pingTotal = 0;
        for (let login of this.logins) {
            unseenTotal += login.unseenCount;
            pingTotal += login.pingCount;
        }
        this._unseenCount.value = unseenTotal;
        this._pingCount.value = pingTotal;
    }

    flashTooltipAsync(message: string, contextElement: HTMLElement, clientX: number, clientY: number) {
        const ttvm = new TooltipPopupViewModel(this, contextElement);
        ttvm.mousePoint = { x: clientX, y: clientY };
        ttvm.text = message;
        ttvm.flashDisplay = true;
        this.popups.push(ttvm);
    }

    alertAsync(message: string, title?: string, options?: Partial<AlertOptions>): Promise<void> {
        return this.showDialogAsync(new AlertViewModel(this, message, title, options));
    }

    promptAsync<TResult>(options: PromptOptions<TResult>): Promise<TResult> {
        const vm = new PromptViewModel(this, options);
        return this.showDialogAsync(vm);
    }

    promptForStringAsync(options: PromptForStringOptions): Promise<string | null> {
        const vm = new PromptForStringViewModel(this, options);
        return this.showDialogAsync(vm);
    }

    async launchUrlAsync(url: string, forceExternal?: boolean): Promise<void> {
        try {
            const canLaunchInternally = !!this.getConfigSettingById("launchImagesInternally");
            forceExternal = (forceExternal ?? false) || (!canLaunchInternally);

            await HostInterop.launchUrl(this, url, forceExternal ?? false);
        }
        catch { }
    }

    @observableProperty
    get noGpuMode() {
        const p = new URLSearchParams(document.location.search);
        return (p.get("nogpu") == "1");
    }

    async launchUpdateUrlAsync(): Promise<void> {
        const p = new URLSearchParams(document.location.search);
        const ver = encodeURIComponent(p.get("ClientVersion")!);
        const platform = encodeURIComponent(p.get("ClientPlatform")!);
        const branch = encodeURIComponent(p.get("ClientBranch")!);
        await this.launchUrlAsync(`https://xariah.net/XarChat/DownloadUpdate?v=${ver}&p=${platform}&b=${branch}`, true);
    }

    showDialogAsync<TResult>(dialog: DialogViewModel<TResult>): Promise<TResult> {
        return new Promise(resolve => {
            dialog.addCloseListener(() => {
                this.dialogs.remove(dialog);
                resolve(dialog.dialogResult);
            });
            for (let p of [...this.popups.iterateValues()]) {
                p.dismissed();
            }
            dialog.onShowing();
            this.dialogs.push(dialog);
        });
    }

    applicationWindowMoved(data: RawSavedWindowLocation) {
        if (!this.appSettings) return;

        let swl = this.appSettings.savedWindowLocations.get(data.desktopMetrics);
        if (!swl) {
            this.appSettings.savedWindowLocations.add(data);
        }
        else {
            swl.updateFromObject(data);
        }
    }

    get chatTextBoxHeight() {
        const value = this.appSettings?.chatTextBoxHeight ?? 90;
        Observable.publishNamedRead(`${ObjectUniqueId.get(this)}-chatTextBoxHeight`, value);
        return value;
    }
    set chatTextBoxHeight(value: number) {
        if (this.appSettings) {
            this.appSettings.chatTextBoxHeight = value;
        }
        Observable.publishNamedUpdate(`${ObjectUniqueId.get(this)}-chatTextBoxHeight`, value);
    }

    private _idleDetection: IdleDetection | null = null;
    private _idleAfterAssign: object | null = null;
    private _idleAfterSec: number | null = null;

    @observableProperty
    userState: IdleDetectionUserState = "active";

    @observableProperty
    screenState: IdleDetectionScreenState = "unlocked";

    private get idleAfterSec() { return this._idleAfterSec; }
    private set idleAfterSec(value: number | null) {
        if (value != this._idleAfterSec) {
            const thisIdleAssign = {};
            this._idleAfterAssign = thisIdleAssign;

            if (this._idleDetection) {
                this._idleDetection.dispose();
                this._idleDetection = null;
            }

            this._idleAfterSec = value;
            if (this._appSettings) {
                this._appSettings.autoIdleSec = value;
            }

            this.logger.logDebug("idleAfterSec set", value);
            if (value != null && value > 0) {
                (async () => {
                    const id = await IdleDetection.createAsync(value, (userState, screenState) => {
                        if (this._idleAfterAssign == thisIdleAssign) {
                            this.logger.logDebug("idledetect", userState, screenState);
                            this.userState = userState;
                            this.screenState = screenState;
                        }    
                    });
                    if (this._idleAfterAssign == thisIdleAssign) {
                        this._idleDetection = id;
                    }
                    else {
                        id.dispose();
                    }
                })();
            }
            else {
                this.userState = "active";
                this.screenState = "unlocked";
            }
        }
    }

    private updateAutoIdleSettings() {
        const autoIdleEnabled = !!this.configBlock.get("global.autoIdle") || !!this.configBlock.get("global.autoAway");
        const autoIdleSec = autoIdleEnabled 
            ? Math.round((+(this.configBlock.get("global.idleAfterMinutes") ?? 10)) * 60)
            : null;
        this.idleAfterSec = autoIdleSec;
    }

    async showSettingsDialogAtLevelAsync(
        activeLoginViewModel: ActiveLoginViewModel | null | undefined, 
        channel: ChannelViewModel | null | undefined, 
        interlocutor: CharacterName | null | undefined,
        level: SettingsLevel | null | undefined) {

        if (!level) {
            level =
                (!!interlocutor) ? SettingsLevel.PMCONVO
                : (!!channel) ? SettingsLevel.CHANNEL
                : (!!activeLoginViewModel) ? SettingsLevel.SESSION
                : SettingsLevel.GLOBAL;
        }

        if (!activeLoginViewModel) {
            activeLoginViewModel = this.currentlySelectedSession;
        }

        if (activeLoginViewModel && !channel && !interlocutor) {
            const selChannel = activeLoginViewModel.selectedChannel;
            if (!channel && selChannel instanceof ChatChannelViewModel) {
                channel = selChannel;
            }
            else if (!interlocutor && selChannel instanceof PMConvoChannelViewModel) {
                interlocutor = selChannel.character;
            }
        }

        using dlg = new SettingsDialogViewModel(this, activeLoginViewModel ?? undefined, channel ?? undefined, interlocutor ?? undefined);
        dlg.selectLevel(level);
        await this.showDialogAsync(dlg);
    }

    async showSettingsDialogAsync(activeLoginViewModel?: ActiveLoginViewModel, interlocutor?: CharacterName) {
        return this.showSettingsDialogAtLevelAsync(activeLoginViewModel, undefined, interlocutor, 
            ((!!interlocutor) ? SettingsLevel.PMCONVO
                : (!!activeLoginViewModel) ? SettingsLevel.SESSION
                : SettingsLevel.GLOBAL));
    }

    async showSettingsDialogForChannelAsync(activeLoginViewModel: ActiveLoginViewModel, channel: ChannelViewModel) {
        return this.showSettingsDialogAtLevelAsync(activeLoginViewModel, channel, undefined, SettingsLevel.CHANNEL);
    }

    async showAboutDialogAsync() {
        const dlg = new AboutViewModel(this);
        await this.showDialogAsync(dlg);
    }

    getMainContextMenuItems(ctxVm: ContextMenuPopupViewModel<() => void>, activeLoginViewModel?: ActiveLoginViewModel) {
        ctxVm.addMenuItem("About XarChat...", () => {
            this.showAboutDialogAsync();
        });

        ctxVm.addSeparator();

        ctxVm.addMenuItem("Global Settings...", () => {
            this.showSettingsDialogAsync();
        });
        if (this.currentlySelectedSession) {
            ctxVm.addMenuItem(`Settings for ${this.currentlySelectedSession.characterName.value}...`, () => {
                this.showSettingsDialogAsync(activeLoginViewModel);
            }); 
        }

        ctxVm.addSeparator();
    }

    getConfigSettingById(configSettingId: string, alvm?: { characterName: CharacterName } | null, channel?: GetConfigSettingChannelViewModel | null) {
        const settingSchema = getConfigSchemaItemById(configSettingId);
        if (settingSchema) {
            const result = this.getConfigEntryHierarchical(settingSchema.configBlockKey, alvm, channel);
            return result ?? settingSchema.defaultValue;
        }
        else {
            return null;
        }
    }

    setConfigSettingById(configSettingId: string, newValue: any, alvm?: { characterName: CharacterName } | null, channel?: GetConfigSettingChannelViewModel | null) {
        const settingSchema = getConfigSchemaItemById(configSettingId);
        if (settingSchema) {
            const settingScopes = new Set<ConfigSchemaScopeType>();
            if (settingSchema.scope) {
                settingSchema.scope.forEach(s => {
                    settingScopes.add(s);
                });
            }

            if (alvm != null) {
                if (channel instanceof ChatChannelViewModel) {
                    if (settingScopes.has("char.chan")) {
                        const settingKey = `character.${alvm.characterName.canonicalValue}.channel.${channel.name.canonicalValue}.${settingSchema.configBlockKey}`;
                        this.configBlock.set(settingKey, newValue);
                        return;
                    }
                }

                if (settingScopes.has("char")) {
                    const settingKey = `character.${alvm.characterName.canonicalValue}.any.${settingSchema.configBlockKey}`;
                    this.configBlock.set(settingKey, newValue);
                    return;
                }
            }
            
            if (settingScopes.has("global")) {
                const settingKey = `global.${settingSchema.configBlockKey}`;
                this.configBlock.set(settingKey, newValue);
                return;
            }
        }
    }

    getConfigEntryHierarchical(key: string, alvm?: { characterName: CharacterName } | null, channel?: GetConfigSettingChannelViewModel | null) {
        return this.getFirstConfigEntryHierarchical([key], alvm, channel);
    }

    getFirstConfigEntryHierarchical(keys: string[], alvm?: { characterName: CharacterName } | null, channel?: GetConfigSettingChannelViewModel | null): (unknown | null) {
        const k: string[] = [];
        if (alvm != null) {
            if (channel != null) {
                const getChannelTitle = () => {
                    if (channel instanceof ChatChannelViewModel) { return channel.title; }
                    if (typeof (channel as any).channelTitle == "string") { return (channel as any).channelTitle as string; }
                    return null;
                };
                const getChannelCategory = () => {
                    if (channel instanceof ChatChannelViewModel) { return channel.channelCategory; }
                    if (typeof (channel as any).channelCategory == "string") { return (channel as any).channelCategory as string; }
                    return null;
                };
                const getCharName = () => {
                    if (channel instanceof PMConvoChannelViewModel) { return channel.character; }
                    if ((channel as any).characterName) { return (channel as any).characterName; }
                    return null;
                };

                const channelTitle = getChannelTitle();
                const channelCategory = getChannelCategory();
                const charName = getCharName();

                if (channelTitle) {
                    for (let key of keys) {
                        k.push(`character.${alvm.characterName.canonicalValue}.channel.${channelTitle.toLowerCase()}.${key}`);
                    }
                }
                if (channelCategory) {
                    for (let key of keys) {
                        k.push(`character.${alvm.characterName.canonicalValue}.channelcategory.${channelCategory.toLowerCase()}.${key}`);
                    }
                }
                if (charName) {
                    for (let key of keys) {
                        k.push(`character.${alvm.characterName.canonicalValue}.pm.${charName.canonicalValue}.${key}`);
                    }
                }
            }
            for (let key of keys) {
                k.push(`character.${alvm.characterName.canonicalValue}.any.${key}`);
            }    
        }
        for (let key of keys) {
            k.push(`global.${key}`);
        }
        return this.configBlock.getFirst(k);
    }

    private readonly _audioCache: Map<string, HTMLAudioElement> = new Map();

    private _currentNotificationAudio: HTMLAudioElement | null = null;
    soundNotification(event: AppNotifyEvent) {
        const nsinfo = getNotificationSoundInfo(event.eventType);
        if (event.activeLoginViewModel && event.activeLoginViewModel.isLoggingIn && nsinfo.isSuppressedDuringConnection) {
            return;
        }

        let fn: string | null = null;
        let useAudioCache = true;

        // XXX : temporarily disable the use of the audio cache to workaround a browser issue
        useAudioCache = false;

        fn = this.getConfigEntryHierarchical(`sound.event.${event.eventType.toString()}`, event.activeLoginViewModel, event.channel) as (string | null);

        if ((this.getConfigSettingById("flashTaskbarButton") ?? true) && nsinfo.shouldFlashWindow) {
            HostInterop.flashWindow();
        }

        if (fn == null || fn == "default:")
        {
            fn = `assets/sfx/${nsinfo.defaultFilename}`;
        }
        else if (fn == "none:") {
            fn = "";
        }
        else if (fn.startsWith("file:")) {
            fn = HostInterop.getLocalFileUrl(fn.substring(5));
        }

        if (fn && fn != "") {
            if (this._currentNotificationAudio != null) {
                this._currentNotificationAudio.pause();
                this._currentNotificationAudio.currentTime = 0;
                this._currentNotificationAudio = null;
            }
    
            let n = useAudioCache ? this._audioCache.get(fn) : null;
            if (!n) {
                n = new Audio(fn);
                if (useAudioCache) {
                    this._audioCache.set(fn, n);
                }
            }
            this._currentNotificationAudio = n;
            this._currentNotificationAudio.currentTime = 0;
            n.play().then(
                () => {},
                (e) => {}
            );
        }
    }

    async showUpdateDialogAsync(currentVersion: string, newVersion: string, changelogBBCode: string, mustUpdate: boolean) {
        const vm = new UpdateInfoDialogViewModel(this);
        vm.currentVersion = currentVersion;
        vm.newVersion = newVersion;
        vm.mustUpdate = mustUpdate;
        vm.changelogBBCode = changelogBBCode;
        const resp = await this.showDialogAsync(vm);
    }

    private _alreadyClosingApplication: boolean = false;
    async closeApplicationAsync(options?: CloseApplicationOptions): Promise<void> {
        if (this._alreadyClosingApplication) { return; }
        this._alreadyClosingApplication = true;
        using _acaReset = asDisposable(() => this._alreadyClosingApplication = false);

        const shouldPrompt = this.getConfigSettingById("promptOnWindowClose");
        if (shouldPrompt && !(options?.bypassPrompt ?? false)) {
            const dontAskAgain = { label: "Don't ask me again", checked: false };

            const resp = await this.promptAsync<boolean>({
                title: "Confirm Exit",
                message: "Are you sure you want to close XarChat?",
                checkboxes: [ dontAskAgain ],
                buttons: [
                    { title: "Yes", resultValue: true, style: DialogButtonStyle.DEFAULT },
                    { title: "No", resultValue: false, style: DialogButtonStyle.CANCEL }
                ],
                closeBoxResult: false
            });

            if (dontAskAgain.checked) {
                this.setConfigSettingById("promptOnWindowClose", false);
            }
            if (!resp) {
                return;
            }
        }
        HostInterop.closeWindow();
    }

    private async showDataCollectionOptInDialog(items: DataCollectionOptInPair[]) {
        const vm = new DataCollectionOptInDialogViewModel(this, items);
        await this.showDialogAsync(vm);
    }

    private initializeDataCollectionOptIn() {
        const results: DataCollectionOptInPair[] = [];
        for (let x of ConfigSchema.settings) {
            if (x.items) {
                for (let xy of this.initializeDataCollectionOptInForItem(x as ConfigSchemaItemDefinitionItem)) {
                    results.push(xy);
                }
            }
            else {
                for (let xy of this.initializeDataCollectionOptInForItem(x as ConfigSchemaItemDefinitionItem)) {
                    results.push(xy);
                }
            }
        }

        if (results.length > 0) {
            this.toasts.addNewToast({ 
                priority: 10,
                canClose: false,
                title: "New Settings to Review",
                description: "There are new important settings you need to review.",
                backgroundColor: "yellow",
                color: "black",
                buttons: [
                    {
                        title: "Review",
                        onClick: async (info, vm) => {
                            await this.showDataCollectionOptInDialog(results);
                            vm.removeToast(info, ToastCloseReason.ToastClicked);
                        }
                    }
                ]
            });
        }
    }

    private initializeDataCollectionOptInForItem(item: ConfigSchemaItemDefinition): DataCollectionOptInPair[] {
        const result: DataCollectionOptInPair[] = [];

        if (item.items) {
            for (let subitem of item.items) {
                const subpairs = this.initializeDataCollectionOptInForItem(subitem);
                for (let subpair of subpairs) {
                    result.push(subpair);
                }
            }
        }
        else {
            const iitem = (item as ConfigSchemaItemDefinitionItem);
            if (iitem.id && iitem.dataCollectionSettingRefId) {
                const alreadyAcked = !!this.getConfigSettingById(iitem.id);
                if (!alreadyAcked) {
                    const refedItem = getConfigSchemaItemById(iitem.dataCollectionSettingRefId);
                    if (refedItem) {
                        result.push({ 
                            notifySettingItem: iitem,
                            actualSettingItem: refedItem, 
                            getCurrentValue: () => !!this.getConfigSettingById(iitem.dataCollectionSettingRefId!),
                            assignFunc: v => this.setConfigSettingById(iitem.dataCollectionSettingRefId!, v),
                            markPrompted: () => this.setConfigSettingById(iitem.id!, true) });
                    }
                }
            }
        }

        return result;
    }
}

export interface DataCollectionOptInPair {
    notifySettingItem: ConfigSchemaItemDefinitionItem;
    actualSettingItem: ConfigSchemaItemDefinitionItem;
    getCurrentValue: () => boolean;
    assignFunc: (v: boolean) => void;
    markPrompted: () => void;
}

export type CloseApplicationOptions = {
    bypassPrompt?: boolean;
}

export type GetConfigSettingChannelViewModel = 
    IChannelStreamViewModel | 
    { channelTitle: string, channelCategory: string } |
    { characterName: CharacterName };

export enum AppNotifyEventType {
    CONNECTED = "connect",
    DISCONNECTED = "disconnect",
    PRIVATE_MESSAGE_RECEIVED = "pm",
    HIGHLIGHT_MESSAGE_RECEIVED = "ping"
}

export interface AppNotifyEvent {
    eventType: AppNotifyEventType,
    activeLoginViewModel: ActiveLoginViewModel,
    channel?: ChannelViewModel
}

export class AppViewModelBBCodeSink implements BBCodeParseSink {
    constructor(
        protected readonly appViewModel: AppViewModel) {
    }

    userClick(name: CharacterName, context: BBCodeClickContext) {
    }

    webpageClick(url: string, forceExternal: boolean, context: BBCodeClickContext) {
        try {
            const maybeProfileTarget = URLUtils.tryGetProfileLinkTarget(url);
            if (maybeProfileTarget != null && !forceExternal) {
                this.userClick(CharacterName.create(maybeProfileTarget), context);
            }
            else {
                this.appViewModel.launchUrlAsync(url, forceExternal);
            }
        }
        catch { }
    }

    async sessionClick(target: string, titleHint: string, context: BBCodeClickContext) {
    }
}


interface NotificationSoundInfo {
    eventType: AppNotifyEventType;
    isSuppressedDuringConnection: boolean;
    shouldFlashWindow: boolean;
    defaultFilename: string;
}

const NOTIFICATION_SOUND_INFOS = new Map<AppNotifyEventType, NotificationSoundInfo>();
function defineNotificationSound(info: NotificationSoundInfo) {
    NOTIFICATION_SOUND_INFOS.set(info.eventType, info);
}
function getNotificationSoundInfo(eventType: AppNotifyEventType): NotificationSoundInfo {
    const res = NOTIFICATION_SOUND_INFOS.get(eventType);
    if (res) { return res; }
    return {
        eventType: eventType,
        isSuppressedDuringConnection: false,
        shouldFlashWindow: false,
        defaultFilename: "default_highlightrecv.mp3"    
    };
}
defineNotificationSound({
    eventType: AppNotifyEventType.CONNECTED,
    isSuppressedDuringConnection: false,
    shouldFlashWindow: false,
    defaultFilename: "default_connect.mp3"
});
defineNotificationSound({
    eventType: AppNotifyEventType.DISCONNECTED,
    isSuppressedDuringConnection: false,
    shouldFlashWindow: false,
    defaultFilename: "default_disconnect.mp3"
});
defineNotificationSound({
    eventType: AppNotifyEventType.HIGHLIGHT_MESSAGE_RECEIVED,
    isSuppressedDuringConnection: true,
    shouldFlashWindow: true,
    defaultFilename: "default_highlightrecv.mp3"
});
defineNotificationSound({
    eventType: AppNotifyEventType.PRIVATE_MESSAGE_RECEIVED,
    isSuppressedDuringConnection: true,
    shouldFlashWindow: true,
    defaultFilename: "default_pmrecv.mp3"
});