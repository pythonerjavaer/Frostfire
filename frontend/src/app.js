import { ownerDeviceClient, OWNER_HINT } from "./owner-device.js";
import { renderRadarConstellation } from "./radar-constellation.js";
import { sourceHealthCounts, sourceHealthGroup, sourceHealthStatus, sourceHealthExplanation, filterSourcesByHealth } from "./radar-source-health.js";
import { initWechatTitleRadar } from "./radar-wechat-titles.js";
import { initBridgeDetails } from "./radar-bridge-details.js";
import { createRadarJobHistory } from "./radar-job-history.js";
import DOMPurify from "dompurify";
import { initRadarPersonal } from "./radar-personal.js";
import { marked } from "marked";
import { Capacitor } from "@capacitor/core";
import { Haptics, ImpactStyle } from "@capacitor/haptics";
import { Preferences } from "@capacitor/preferences";
import { MUSIC_CREATION_TEMPLATES, buildMusicBlueprint, soundscapeEngine } from "./music-creator.js";
import { initOblivionArchive, openOblivionArchive } from "./oblivion-archive.js";
import { initProductDomains } from "./product-domains.js";
import { initFinanceTools } from "./finance-tools.js";
import {
  PRODUCT_NAV_ITEMS,
  globalAuthCopy,
  normalizeProductId,
  productDialogIdsToClose,
} from "./product-navigation.js";
import {
  DEFAULT_FUTURE_RADAR_STATUS,
  FUTURE_RADAR_OPPORTUNITY_READ_TIMEOUT_MS,
  TIER_CODES,
  buildFutureRadarJobsQuery,
  buildFutureRadarCompanyJobsQuery,
  canonicalStarfieldCode,
  createCoalescedRadarReload,
  filterJobsByStarfields,
  formatOrganizationAssessment,
  formatScoringFactors,
  futureRadarActiveRunTypes,
  futureRadarAiSearchNotice,
  futureRadarCoverageCopy,
  futureRadarOpportunityDateCopy,
  futureRadarOpportunityErrorCopy,
  futureRadarOriginalRating,
  futureRadarOpportunitySource,
  futureRadarPublicOpportunityUrl,
  futureRadarRunErrorCopy,
  futureRadarRunSuccessCopy,
  futureRadarSourceErrorCopy,
  futureRadarTierQuery,
  futureRadarVisibleCategoryCount,
  jobTierBucket,
  partitionJobsByPriority,
  starfieldLabel,
} from "./recruitment-radar.js";

import "./styles.css";
import { radarPollingGate, radarOpportunityPollingGate, RADAR_STATUS_INTERVAL_MS } from "./radar-polling.js";

marked.setOptions({ gfm: true, breaks: true });

const configuredApiBase = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");
const API_BASE = configuredApiBase || "/api";
const ownerDevice = ownerDeviceClient({
  base: API_BASE, page: window.location, native: Capacitor.isNativePlatform(),
  store: () => window.localStorage,
});
const STORAGE_KEYS = {
  token: "frostfire_token",
  workspace: "frostfire_workspace",
  musicEnabled: "bingyan_music_enabled",
  musicVolume: "bingyan_music_volume",
  musicBlueprint: "bingyan_music_blueprint",
  activeProduct: "bingyan_active_product",
  pendingProduct: "bingyan_pending_product",
  photonCreations: "bingyan_photon_creations",
};
const WORKSPACE_ORDER = ["legal", "general", "finance"];
const CHATGPT_MONITOR_SOURCE_COUNT = 9;
const RECRUITMENT_REFRESH_LABEL = "同步候选源 ↻";
const FUTURE_RADAR_POLL_INTERVAL_MS = 3 * 60 * 60 * 1000;
const FUTURE_RADAR_RUN_STATUS_POLL_MS = RADAR_STATUS_INTERVAL_MS;
const FUTURE_RADAR_MANUAL_DEBOUNCE_SECONDS = 20;
const FUTURE_RADAR_SCAN_TYPES = Object.freeze(["quick", "deep"]);
const FUTURE_RADAR_REQUEST_CONTROLLERS = new Set();
let productDomains = null;
let financeTools = null;
let futureRadarMapController = null;
let futureRadarMapLoading = null;
const WORKSPACE_META = {
  legal: { symbol: "§", eyebrow: "FROST", themeName: "寒冰域", label: "寒冰域", hero: "有些东西决定世界如何运行，也决定什么不能被越过。", description: "当前从合同、合规、义务、期限与风险开始。", lens: "来源" },
  general: { symbol: "✦", eyebrow: "AURORA · 未来推演", themeName: "极光域", label: "极光域", hero: "在时间的流动中，看见尚未成形的可能。", description: "从规律与变化中辨认未来方向；未来雷达负责向外探索现实机会。", lens: "预测" },
  finance: { symbol: "↗", eyebrow: "EMBER · 变化与判断", themeName: "烈火域", label: "烈火域", hero: "让变化显出形状，让判断点燃方向。", description: "在假设与证据之间推演影响，形成可复核的判断。", lens: "来源" },
};
const PHOTON_TRACKS = {
  text: { label: "文字", purpose: "文案、文章、诗歌、演讲与表达", format: ["作品标题", "核心表达", "完整文本", "一句备选方向"] },
  visual: { label: "视觉", purpose: "海报、封面、摄影、概念图与图像提示词", format: ["视觉标题", "核心意象", "构图", "光线", "材质", "色彩方向", "可复制的图像生成提示词"] },
  narrative: { label: "叙事", purpose: "故事、角色、短片、MV、广告与分镜", format: ["标题", "核心冲突", "人物或主体", "结构", "关键场景", "结尾方向"] },
  brand: { label: "品牌", purpose: "命名、Slogan、品牌人格、语言与视觉方向", format: ["品牌名称", "品牌核心", "Slogan", "语言风格", "视觉方向", "一个备选方案"] },
  interface: { label: "界面", purpose: "网页、App、产品首页、交互与微文案", format: ["页面目标", "信息结构", "主视觉", "关键模块", "交互方式", "核心文案", "给 Codex 的简短实现说明"] },
  sound: { label: "声音概念", purpose: "曲风、结构、情绪、场景、专辑或 MV 方向", format: ["作品概念", "情绪曲线", "节奏与结构", "乐器或声音材质", "视觉联想", "MV 或现场方向"] },
};
const PHOTON_STYLE_META = {
  heat: ["冷静", "炽烈"], chaos: ["秩序", "混沌"], complexity: ["极简", "繁复"],
  surreal: ["现实", "超现实"], bold: ["克制", "狂放"], dark: ["明亮", "暗黑"],
};

const storage = {
  async get(key) {
    try {
      const result = await Preferences.get({ key });
      return result.value;
    } catch (_) {
      return localStorage.getItem(key);
    }
  },
  async set(key, value) {
    try { await Preferences.set({ key, value }); }
    catch (_) { localStorage.setItem(key, value); }
  },
  async remove(key) {
    try { await Preferences.remove({ key }); }
    catch (_) { localStorage.removeItem(key); }
  },
};

const state = {
  token: null,
  user: null,
  ownerUsage: false,
  usageRequested: new URLSearchParams(window.location.search).get("admin") === "usage",
  sessionId: null,
  sessions: [],
  documents: [],
  workspaces: [],
  workspace: "general",
  authMode: "login",
  sending: false,
  latestEvidence: { sources: [], tools: [] },
  crossExamDocuments: { legal: [], finance: [] },
  crossExamRunning: false,
  spaceTemplates: [],
  spaces: [],
  billing: null,
  selectedTemplateId: "project_engineer",
  activeSpaceId: null,
  studioRunning: false,
  spacePreflightTimer: null,
  recruitmentProfile: null,
  recruitmentJobs: [],
  recruitmentTierFilter: "BALANCED",
  recruitmentWatches: [],
  recruitmentSyncStatus: null,
  recruitmentHomePreview: null,
  futureRadar: {
    dashboard: null,
    view: "companies",
    pipelineSummary: null,
    companies: [],
    totalCompanies: 0,
    deadlineJobs: [],
    companyExpansions: new Map(),
    jobs: [],
    jobsLoaded: false,
    jobsError: "",
    jobsUnavailable: false,
    totalJobs: 0,
    page: 1,
    pageSize: 20,
    opportunityStats: {},
    opportunityStatsQuery: "",
    opportunityRevision: null,
    opportunityChangeCursor: null,
    jobsRequestId: 0,
    jobsLoading: false,
    jobsRequestQuery: "",
    jobsRequestController: null,
    jobsRequestPromise: null,
    jobsAppliedQuery: "",
    jobsAppliedTier: "BALANCED",
    jobsAppliedView: "companies",
    jobsAppliedPage: 1,
    jobsAppliedPageSize: 20,
    pollOpportunityController: null,
    snapshotRequestId: 0,
    searchScope: {},
    searchCoverage: null,
    searchStatus: "pending",
    programs: [],
    events: [],
    sources: [],
    sourcesLoaded: false,
    sourceHealthFilter: "all",
    sourceRetrying: null,
    sourceRetryFeedback: "",
    sourcesRequestId: 0,
    runs: [],
    activeTab: "jobs",
    lastEventId: null,
    pollingTimer: null,
    polling: false,
    loading: false,
    runStarting: { quick: false, deep: false },
    runDelayUntil: { quick: 0, deep: 0 },
    runDelayTimer: { quick: null, deep: null },
    runStatusPollTimer: { quick: null, deep: null },
    runStatusPollPending: { quick: false, deep: false },
    runStatusTracking: { quick: false, deep: false },
    terminalSnapshotPromise: null,
    manualRecoveryPromise: null,
    activeRunTypes: new Set(),
    filters: { q: "", company: "", city: "", industry: "", employer_type: "", program_id: "", status: DEFAULT_FUTURE_RADAR_STATUS, application_status: "", verification_status: "", source_id: "", event_type: "", sort: "changed", opening_after: "", opening_before: "", closing_after: "", closing_before: "" },
  },
  activeProduct: null,
  music: {
    enabled: false,
    playing: false,
    loading: false,
    volume: 0.18,
    currentTrack: null,
    status: "idle",
    error: null,
    muted: false,
    minimized: false,
    source: "local_composer",
    creationTemplate: "cosmos",
    creationScale: "minor_pentatonic",
    creationInstruments: ["piano", "strings", "bass", "bells"],
    vocalProfile: "none",
  },
  photon: {
    loading: false,
    current: null,
    creations: [],
    creationsLoaded: false,
  },
};

let productLaunchReady = false;
let queuedProductLaunch = null;

const $ = (id) => document.getElementById(id);
const elements = {
  authView: $("auth-view"), appView: $("app-view"), authForm: $("auth-form"),
  authKicker: $("auth-kicker"), authTitle: $("auth-title"), authDescription: $("auth-description"),
  authSubmit: $("auth-submit"), authError: $("auth-error"), authSwitch: $("auth-switch"),
  authSwitchCopy: $("auth-switch-copy"), privacyRow: $("privacy-row"),
  authModeLogin: $("auth-mode-login"), authModeRegister: $("auth-mode-register"),
  privacyAccepted: $("privacy-accepted"), username: $("username"), password: $("password"),
  workspaceTabs: $("workspace-tabs"), workspacePanelTitle: $("workspace-panel-title"),
  workspaceEyebrow: $("workspace-eyebrow"), workspaceTitle: $("workspace-title"),
  workspaceHeroCopy: $("workspace-hero-copy"), workspaceIndicator: $("workspace-indicator"),
  sceneArrival: $("scene-arrival"), sceneArrivalEyebrow: $("scene-arrival-eyebrow"),
  sceneArrivalTitle: $("scene-arrival-title"), sceneArrivalCopy: $("scene-arrival-copy"),
  heroSymbol: $("hero-symbol"), lensLabel: $("lens-label"), lensScore: $("lens-score"),
  sessionList: $("session-list"), sessionCount: $("session-count"), documentList: $("document-list"),
  documentCount: $("document-count"), documentInput: $("document-input"), knowledgeTitle: $("knowledge-title"),
  uploadLabel: $("upload-label"), workspaceBoundary: $("workspace-boundary"), chatWindow: $("chat-window"),
  chatForm: $("chat-form"), messageInput: $("message-input"), sendButton: $("send-button"),
  conversationTitle: $("conversation-title"), composerHint: $("composer-hint"),
  conversationPanel: $("conversation-panel"), knowledgePanel: $("knowledge-panel"),
  panelBackdrop: $("panel-backdrop"), toast: $("toast"), networkStatus: $("network-status"),
  currentUsername: $("current-username"), avatar: $("avatar"), sidebarUsername: $("sidebar-username"),
  sidebarAvatar: $("sidebar-avatar"), settingsDialog: $("settings-dialog"),
  settingsUsername: $("settings-username"), settingsAvatar: $("settings-avatar"),
  deleteAccountForm: $("delete-account-form"), deletePassword: $("delete-password"),
  deleteConfirmation: $("delete-confirmation"), deleteError: $("delete-error"),
  consentDialog: $("consent-dialog"), evidenceProgress: $("evidence-progress"),
  evidencePercent: $("evidence-percent"), evidenceTitle: $("evidence-title"),
  evidenceSummary: $("evidence-summary"), evidenceDetail: $("evidence-detail"),
  crossExamDialog: $("cross-exam-dialog"), crossExamFocus: $("cross-focus"),
  crossExamRun: $("cross-exam-run"), crossExamResults: $("cross-exam-results"),
  crossExamError: $("cross-exam-error"), crossLegalCount: $("cross-legal-count"),
  crossFinanceCount: $("cross-finance-count"),
  studioDialog: $("studio-dialog"), studioTemplateGrid: $("space-template-grid"),
  spaceForm: $("space-form"), spaceName: $("space-name"), spaceDescription: $("space-description"),
  spaceRules: $("space-rules"), spaceBudget: $("space-budget"), spaceCreate: $("space-create"),
  spaceFormError: $("space-form-error"), spaceList: $("space-list"), spaceCount: $("space-count"),
  billingPlan: $("billing-plan"), billingUsage: $("billing-usage"), spaceRunner: $("space-runner"),
  runnerIcon: $("runner-icon"), runnerName: $("runner-name"), runnerBudget: $("runner-budget"),
  runnerInput: $("runner-input"), runnerSend: $("runner-send"), runnerOutput: $("runner-output"),
  runnerRoute: $("runner-route"), runnerEstimatedInput: $("runner-estimated-input"),
  runnerOutputCeiling: $("runner-output-ceiling"), runnerCallCount: $("runner-call-count"),
  runnerCacheState: $("runner-cache-state"), runnerImpact: $("runner-impact"),
  runnerHistory: $("runner-history"), runnerHistoryRefresh: $("runner-history-refresh"),
  recruitmentDialog: $("recruitment-dialog"), recruitmentForm: $("recruitment-form"),
  recruitmentRoles: $("recruitment-roles"), recruitmentIndustries: $("recruitment-industries"), recruitmentLocations: $("recruitment-locations"),
  recruitmentJobs: $("recruitment-jobs"), recruitmentStatus: $("recruitment-source-status"),
  recruitmentRefresh: $("recruitment-refresh"), recruitmentSave: $("recruitment-save"),
  recruitmentError: $("recruitment-error"), recruitmentMonitorPools: $("recruitment-monitor-pools"),
  recruitmentDeadlineAlerts: $("recruitment-deadline-alerts"),
  recruitmentWatchForm: $("recruitment-watch-form"), recruitmentWatchCompany: $("recruitment-watch-company"),
  recruitmentWatchAdd: $("recruitment-watch-add"), recruitmentWatchList: $("recruitment-watch-list"),
  futureRadarRun: $("future-radar-run"), futureRadarRunLabel: $("future-radar-run-label"),
  futureRadarDeepRun: $("future-radar-deep-run"), futureRadarDeepRunLabel: $("future-radar-deep-run-label"),
  futureRadarActionStatus: $("future-radar-action-status"), futureRadarDashboard: $("future-radar-dashboard"),
  futureRadarPipeline: $("future-radar-pipeline"),
  futureRadarLastScan: $("future-radar-last-scan"), futureRadarLastSuccess: $("future-radar-last-success"),
  futureRadarSourceHealth: $("future-radar-source-health"), futureRadarLiveState: $("future-radar-live-state"),
  futureRadarLoading: $("future-radar-loading"), futureRadarError: $("future-radar-error"),
  futureRadarPrograms: $("future-radar-programs"), futureRadarEvents: $("future-radar-events"),
  futureRadarSources: $("future-radar-sources"), futureRadarRuns: $("future-radar-runs"),
  futureRadarPagination: $("future-radar-pagination"), futureRadarPagePrev: $("future-radar-page-prev"),
  futureRadarPageNext: $("future-radar-page-next"), futureRadarPageStatus: $("future-radar-page-status"),
  futureRadarOpportunityCount: $("future-radar-opportunity-count"),
  futureRadarOpportunityRefresh: $("future-radar-opportunity-refresh"), futureRadarReturnToPool: $("future-radar-return-to-pool"),
  futureRadarOpportunitySummary: $("future-radar-opportunity-summary"),
  futureRadarOpportunityCoverage: $("future-radar-opportunity-coverage"),
  futureRadarFilterForm: $("future-radar-filter-form"), futureRadarFilterQuery: $("future-radar-filter-query"),
  futureRadarFilterCompany: $("future-radar-filter-company"), futureRadarFilterCity: $("future-radar-filter-city"),
  futureRadarFilterIndustry: $("future-radar-filter-industry"), futureRadarFilterEmployerType: $("future-radar-filter-employer-type"),
  futureRadarFilterProgram: $("future-radar-filter-program"),
  futureRadarFilterApplication: $("future-radar-filter-application"),
  futureRadarFilterStatus: $("future-radar-filter-status"), futureRadarFilterVerification: $("future-radar-filter-verification"),
  futureRadarFilterSource: $("future-radar-filter-source"), futureRadarFilterEvent: $("future-radar-filter-event"),
  futureRadarFilterSort: $("future-radar-filter-sort"), futureRadarFilterOpeningAfter: $("future-radar-filter-opening-after"),
  futureRadarFilterOpeningBefore: $("future-radar-filter-opening-before"), futureRadarFilterClosingAfter: $("future-radar-filter-closing-after"),
  futureRadarFilterClosingBefore: $("future-radar-filter-closing-before"), futureRadarFilterReset: $("future-radar-filter-reset"),
  homeDeadlineAlerts: $("home-deadline-alerts"), homeAlertTitle: $("home-alert-title"),
  homeAlertList: $("home-alert-list"),
  resonanceDialog: $("resonance-dialog"), traceDialog: $("trace-dialog"),
  musicDialog: $("music-dimension-dialog"), musicMiniPlayer: $("music-mini-player"),
  musicMiniTrack: $("music-mini-track"), musicMiniToggle: $("music-mini-toggle"),
  musicMiniMute: $("music-mini-mute"), musicDialogMinimize: $("music-dialog-minimize"),
  musicCurrentTrack: $("music-current-track"), musicCurrentArtist: $("music-current-artist"),
  musicStatus: $("music-status"), musicPlayToggle: $("music-play-toggle"),
  musicVolume: $("music-volume"), musicVolumeOutput: $("music-volume-output"),
  musicEnable: $("music-enable"), musicDisable: $("music-disable"), musicFooterMinimize: $("music-footer-minimize"),
  musicCreationTitle: $("music-creation-title"), musicCreationStyle: $("music-creation-style"),
  musicCreationMood: $("music-creation-mood"), musicCreationTempo: $("music-creation-tempo"),
  musicTempoOutput: $("music-tempo-output"), musicCreationTexture: $("music-creation-texture"),
  musicCreationDescription: $("music-creation-description"), musicBlueprint: $("music-blueprint"),
  musicRewrite: $("music-rewrite"), musicCopyBlueprint: $("music-copy-blueprint"), musicVocalProfile: $("music-vocal-profile"),
  photonDialog: $("photon-projection-dialog"), photonInspiration: $("photon-inspiration"),
  photonInputCount: $("photon-input-count"), photonWorldField: $("photon-world-field"),
  photonWorldSelect: $("photon-world-select"), photonWorldNote: $("photon-world-note"),
  photonSkeleton: $("photon-skeleton"), photonProject: $("photon-project"), photonError: $("photon-error"),
  photonResultMode: $("photon-result-mode"), photonResultTrack: $("photon-result-track"),
  photonResultSource: $("photon-result-source"), photonResultStyle: $("photon-result-style"),
  photonResultUsage: $("photon-result-usage"), photonResultBody: $("photon-result-body"),
  photonCopy: $("photon-copy"), photonSave: $("photon-save"), photonHistoryList: $("photon-history-list"),
  mobileWorldNavigation: $("mobile-world-navigation"),
  worldMapDialog: $("world-map-dialog"), worldMapCurrent: $("world-map-current"),
  deviceOption: $("owner-device-option"), trustDevice: $("owner-device-trust"),
  deviceSignin: $("owner-device-signin"),
  adminUsageLauncher: $("admin-usage-launcher"), adminUsageDialog: $("admin-usage-dialog"),
  adminUsageAuth: $("admin-usage-auth"), adminUsageToken: $("admin-usage-token"),
  adminUsageConnect: $("admin-usage-connect"), adminUsageError: $("admin-usage-error"),
  adminUsageContent: $("admin-usage-content"), adminUsageStatus: $("admin-usage-status"),
  adminUsageUpdated: $("admin-usage-updated"), adminUsageCards: $("admin-usage-cards"),
  adminUsageSeries: $("admin-usage-series"), adminUsageRefresh: $("admin-usage-refresh"),
  adminUsageLock: $("admin-usage-lock"), adminUsageClose: $("admin-usage-close"),
};

if (elements.recruitmentRefresh) {
  elements.recruitmentRefresh.textContent = RECRUITMENT_REFRESH_LABEL;
  elements.recruitmentRefresh.title = "同步已接入的公开候选源、官网哨站与本地记录到机会池；不执行 Deep Scan，也不主动读取 ChatGPT 对话。";
  elements.recruitmentRefresh.setAttribute("aria-label", "同步已有候选源与官网哨站");
}

function activeWorkspace() {
  const rawWorkspace = state.workspaces.find((item) => item.id === state.workspace) || {
    id: "general",
    label: "通用文档",
    description: "围绕个人资料进行可追溯的问答与总结。",
    boundary: "请核对关键事实与来源。",
    hero: "把散落的信息，凝成可验证的洞见。",
    lens: "来源覆盖",
    quick_actions: [],
  };
  const meta = WORKSPACE_META[state.workspace] || WORKSPACE_META.general;
  return {
    ...rawWorkspace,
    label: meta.label,
    hero: meta.hero,
    description: meta.description,
    lens: meta.lens,
  };
}

async function haptic() {
  if (!Capacitor.isNativePlatform()) return;
  try { await Haptics.impact({ style: ImpactStyle.Light }); } catch (_) {}
}

const sceneEntryTimers = new WeakMap();

function playSceneEntry(target, duration = 2100) {
  if (!target) return;
  window.clearTimeout(sceneEntryTimers.get(target));
  target.classList.remove("scene-entering");
  void target.offsetWidth;
  target.classList.add("scene-entering");
  sceneEntryTimers.set(target, window.setTimeout(() => {
    target.classList.remove("scene-entering");
    sceneEntryTimers.delete(target);
  }, duration));
}

function playWorkspaceEntry(workspaceId) {
  const meta = WORKSPACE_META[workspaceId] || WORKSPACE_META.general;
  elements.appView.dataset.scene = workspaceId;
  elements.sceneArrivalEyebrow.textContent = meta.eyebrow;
  elements.sceneArrivalTitle.textContent = meta.themeName;
  elements.sceneArrivalCopy.textContent = meta.hero;
  playSceneEntry(elements.appView, 2400);
}

const rotaryCompasses = new Map();
const productSwitchers = new Set();

function updateProductSwitchers(product) {
  const activeProduct = normalizeProductId(product);
  productSwitchers.forEach((navigation) => {
    navigation.querySelectorAll("[data-product-switch]").forEach((button) => {
      const active = button.dataset.productSwitch === activeProduct;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
  });
}

function createProductSwitcher(context) {
  const navigation = document.createElement("nav");
  navigation.className = "product-switcher";
  navigation.dataset.productSwitcher = context;
  navigation.setAttribute("aria-label", "切换冰焰产品");

  const worldMapButton = document.createElement("button");
  worldMapButton.type = "button";
  worldMapButton.className = "product-switcher-map";
  worldMapButton.dataset.productMapOpen = "true";
  worldMapButton.title = "冰焰世界地图";
  worldMapButton.setAttribute("aria-label", "打开冰焰世界地图");
  worldMapButton.append(makeElement("i", "", "◈"), makeElement("span", "", "世界地图"));
  worldMapButton.addEventListener("click", openWorldMap);
  navigation.appendChild(worldMapButton);

  PRODUCT_NAV_ITEMS.forEach((item) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.productSwitch = item.id;
    button.title = `${item.label} · ${item.english}`;
    button.setAttribute("aria-label", `切换到${item.label}`);
    button.append(makeElement("i", "", item.symbol), makeElement("span", "", item.label));
    button.addEventListener("click", () => launchProduct(item.id));
    navigation.appendChild(button);
  });
  productSwitchers.add(navigation);
  return navigation;
}

function setupProductSwitchers() {
  const appHeader = elements.appView.querySelector(":scope > .app-header");
  if (appHeader && !elements.appView.querySelector(":scope > [data-product-switcher]")) {
    appHeader.after(createProductSwitcher("workspace"));
  }

  PRODUCT_NAV_ITEMS.filter((item) => item.dialogId).forEach((item) => {
    const dialog = $(item.dialogId);
    const shell = dialog?.firstElementChild;
    const header = shell ? [...shell.children].find((child) => child.matches("header")) : null;
    if (!header || shell.querySelector(":scope > [data-product-switcher]")) return;
    header.after(createProductSwitcher(item.id));
  });
  updateProductSwitchers(state.activeProduct || state.workspace);
}

function closeOpenProductDialogs(nextProduct = null) {
  productDialogIdsToClose(nextProduct).forEach((dialogId) => {
    const dialog = $(dialogId);
    if (!dialog?.open) return;
    dialog.close();
    if (dialogId === "music-dimension-dialog") {
      state.music.minimized = state.music.enabled;
      renderMusicUI();
    }
  });
}

function setupRotaryCompass(container) {
  if (!container || rotaryCompasses.has(container.dataset.rotaryCompass)) return;
  const id = container.dataset.rotaryCompass;
  const cards = [...container.querySelectorAll("[data-launch]")];
  if (!cards.length) return;
  const compass = {
    id,
    container,
    cards,
    rotation: 0,
    startRotation: 0,
    startX: 0,
    startY: 0,
    dragging: false,
    moved: false,
    pointerId: null,
    pressedCard: null,
    pointerActivation: null,
    suppressNextClick: false,
    selectedIndex: 0,
    wheelLocked: false,
  };
  const step = () => (Math.PI * 2) / compass.cards.length;
  const render = () => {
    const compact = window.innerWidth <= 520;
    const radiusX = compact ? Math.min(240, container.clientWidth * .78) : Math.min(id === "landing" ? 320 : 300, container.clientWidth * .39);
    const baseRadiusY = compact ? 118 : id === "landing" ? 104 : 94;
    let selectedIndex = 0;
    let selectedDepth = -1;
    const layout = compass.cards.map((card, index) => {
      const angle = compass.rotation + index * step();
      const cosine = Math.cos(angle);
      const depth = (cosine + 1) / 2;
      const scale = .54 + depth * .46;
      const x = Math.sin(angle) * radiusX;
      card.dataset.compassDepth = depth.toFixed(3);
      if (depth > selectedDepth) {
        selectedDepth = depth;
        selectedIndex = index;
      }
      return { card, index, cosine, depth, scale, x };
    });
    compass.selectedIndex = selectedIndex;
    compass.cards.forEach((card, index) => {
      const visible = Number(card.dataset.compassDepth) >= .08;
      const selected = index === selectedIndex;
      card.setAttribute("aria-hidden", String(!visible));
      card.setAttribute("data-compass-selected", String(selected));
      card.setAttribute("aria-current", selected ? "true" : "false");
      card.tabIndex = selected ? 0 : -1;
    });
    // Opposite sides of the ellipse can have the same x coordinate. Size the
    // vertical orbit from actual cards so a foreground card cannot cover the
    // centre of another visible button (notably EMBER over Future Radar on
    // the initial map). Keep that radius stable throughout a drag.
    const inDrag = compass.dragging && compass.moved;
    let radiusY = inDrag ? compass.radiusY || baseRadiusY : baseRadiusY;
    if (!inDrag) {
      const measured = layout.map((item) => ({ ...item, width: item.card.offsetWidth, height: item.card.offsetHeight }));
      for (const target of measured) {
        if (target.depth < .08) continue;
        for (const foreground of measured) {
          if (foreground.depth <= target.depth || !foreground.width || !foreground.height) continue;
          const horizontalGap = Math.abs(foreground.x - target.x);
          const verticalFactor = Math.abs(foreground.cosine - target.cosine);
          if (horizontalGap < foreground.width * foreground.scale / 2 + 8 && verticalFactor > .001) {
            radiusY = Math.max(radiusY, (foreground.height * foreground.scale / 2 + 8) / verticalFactor);
          }
        }
      }
      compass.radiusY = radiusY;
    }
    layout.forEach(({ card, depth, scale, x, cosine }) => {
      card.style.setProperty("--compass-x", `${x}px`);
      card.style.setProperty("--compass-y", `${cosine * radiusY}px`);
      card.style.setProperty("--compass-scale", scale.toFixed(3));
      card.style.setProperty("--compass-opacity", (.12 + depth * .88).toFixed(3));
      card.style.setProperty("--compass-blur", `${((1 - depth) * 2.6).toFixed(2)}px`);
      card.style.zIndex = String(Math.round(10 + depth * 90));
    });
    container.dataset.selectedProduct = compass.cards[selectedIndex].dataset.launch || "";
  };
  const snap = () => {
    compass.rotation = Math.round(compass.rotation / step()) * step();
    container.classList.add("is-snapping");
    render();
    window.setTimeout(() => container.classList.remove("is-snapping"), 360);
  };
  const rotate = (direction) => {
    compass.rotation -= direction * step();
    snap();
  };
  const rotateCardToFront = (card) => {
    const index = compass.cards.indexOf(card);
    if (index < 0 || index === compass.selectedIndex) return;
    const baseRotation = -index * step();
    const fullTurn = Math.PI * 2;
    compass.rotation = baseRotation + Math.round((compass.rotation - baseRotation) / fullTurn) * fullTurn;
    snap();
  };
  const visibleCard = (target) => {
    const card = target?.closest?.('[data-launch][aria-hidden="false"]');
    return card && cards.includes(card) ? card : null;
  };
  container.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.isPrimary === false || compass.dragging) return;
    compass.dragging = true;
    compass.moved = false;
    compass.pointerId = event.pointerId;
    compass.pressedCard = visibleCard(event.target);
    compass.pointerActivation = null;
    compass.suppressNextClick = false;
    compass.startX = event.clientX;
    compass.startY = event.clientY;
    compass.startRotation = compass.rotation;
  });
  container.addEventListener("pointermove", (event) => {
    if (!compass.dragging || event.pointerId !== compass.pointerId) return;
    const deltaX = event.clientX - compass.startX;
    const deltaY = event.clientY - compass.startY;
    if (!compass.moved) {
      // A click (including normal hand jitter) must not move its hit target
      // between pointerdown and click. Only an actual drag changes the orbit.
      if (Math.hypot(deltaX, deltaY) <= 5) return;
      compass.moved = true;
      container.classList.add("is-dragging");
      if (!container.hasPointerCapture(event.pointerId)) container.setPointerCapture(event.pointerId);
    }
    if (event.cancelable && Math.abs(deltaX) >= Math.abs(deltaY)) event.preventDefault();
    compass.rotation = compass.startRotation + deltaX / Math.max(150, container.clientWidth) * Math.PI * 2;
    render();
  });
  const endDrag = (event) => {
    if (!compass.dragging || event.pointerId !== compass.pointerId) return;
    compass.dragging = false;
    container.classList.remove("is-dragging");
    const cancelled = event.type === "pointercancel" || event.type === "lostpointercapture";
    compass.suppressNextClick = compass.moved || cancelled;
    compass.pointerActivation = { card: cancelled || compass.moved ? null : compass.pressedCard };
    compass.pressedCard = null;
    compass.pointerId = null;
    if (container.hasPointerCapture(event.pointerId)) container.releasePointerCapture(event.pointerId);
    // Snapping a non-drag can change which overlapping card receives click.
    if (compass.moved) snap();
  };
  container.addEventListener("pointerup", endDrag);
  container.addEventListener("pointercancel", endDrag);
  container.addEventListener("lostpointercapture", endDrag);
  container.addEventListener("pointerleave", (event) => {
    if (compass.dragging && !compass.moved && event.pointerId === compass.pointerId) {
      endDrag({ ...event, pointerId: event.pointerId, type: "pointercancel" });
    }
  });
  container.addEventListener("click", (event) => {
    // Own compass activation here. The generic [data-launch] listener must
    // not run again after rotation changes the card stacking order.
    event.preventDefault();
    event.stopImmediatePropagation();
    const pointerClick = event.detail !== 0;
    const suppressed = pointerClick && compass.suppressNextClick;
    const card = pointerClick && compass.pointerActivation
      ? compass.pointerActivation.card : visibleCard(event.target);
    compass.pointerActivation = null;
    compass.suppressNextClick = false;
    if (suppressed || !card) return;
    const product = card.dataset.launch;
    rotateCardToFront(card);
    launchProduct(product);
  }, true);
  container.addEventListener("wheel", (event) => {
    if (compass.wheelLocked) return;
    const amount = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (Math.abs(amount) < 4) return;
    event.preventDefault();
    compass.wheelLocked = true;
    rotate(amount > 0 ? 1 : -1);
    window.setTimeout(() => { compass.wheelLocked = false; }, 180);
  }, { passive: false });
  container.addEventListener("keydown", (event) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    rotate(event.key === "ArrowRight" ? 1 : -1);
  });
  const controls = document.querySelector(`[data-compass-controls="${id}"]`);
  controls?.querySelectorAll("[data-compass-step]").forEach((button) => {
    button.addEventListener("click", () => rotate(Number(button.dataset.compassStep)));
  });
  compass.render = render;
  rotaryCompasses.set(id, compass);
  render();
}

function setupRotaryCompasses() {
  document.querySelectorAll("[data-rotary-compass]").forEach(setupRotaryCompass);
  window.addEventListener("resize", () => rotaryCompasses.forEach((compass) => compass.render()));
}

async function api(path, options = {}) {
  const { preserveAuthOn401 = false, signal: externalSignal, timeoutMs = 15000, ...requestOptions } = options;
  const isRadarRead = !["/recruitment/monitor-pools", "/recruitment/watches"].includes(path)
    && !path.startsWith("/future-radar/application-records")
    && (path.startsWith("/future-radar/") || path.startsWith("/recruitment/"))
    && (!options.method || options.method === "GET");
  const readGate = path.startsWith("/future-radar/opportunities") ? radarOpportunityPollingGate : radarPollingGate;
  if (isRadarRead) readGate.assertAllowed();
  const headers = new Headers(options.headers || {});
  if (state.token) headers.set("Authorization", `Bearer ${state.token}`);
  if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
  const controller = new AbortController();
  const isRadarRequest = path.startsWith("/future-radar/") || path.startsWith("/recruitment/");
  if (isRadarRequest) FUTURE_RADAR_REQUEST_CONTROLLERS.add(controller);
  const cancel = () => controller.abort(externalSignal.reason);
  externalSignal?.addEventListener("abort", cancel, { once: true });
  if (externalSignal?.aborted) cancel();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(API_BASE + path, { ...requestOptions, headers, signal: controller.signal });
    if (response.status === 401 && !preserveAuthOn401 && !path.startsWith("/auth/login")) {
      await logout(false);
    }
    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      let errorCode = "";
      try {
        const errorPayload = await response.json();
        const responseDetail = errorPayload?.detail;
        if (responseDetail && typeof responseDetail === "object") {
          detail = responseDetail.message || responseDetail.code || detail;
          errorCode = responseDetail.code || "";
        } else if (responseDetail) detail = String(responseDetail);
      } catch (_) {}
      const requestError = new Error(detail);
      requestError.status = response.status;
      requestError.code = errorCode;
      requestError.retryAfter = response.headers.get("Retry-After");
      throw requestError;
    }
    const result = response.status === 204 ? null : await response.json();
    if (isRadarRead) readGate.success();
    return result;
  } catch (error) {
    if (controller.signal.aborted && controller.signal.reason?.code === "AUTH_REQUIRED") throw controller.signal.reason;
    // A superseded selection is cancellation, not a network timeout or a reason
    // to replace the latest selection with an error from the previous request.
    if (externalSignal?.aborted) throw externalSignal.reason || error;
    if (isRadarRead) readGate.failure(error);
    if (error.name === "AbortError") {
      const requestError = new Error("请求超时，请检查服务是否已启动或稍后重试。");
      requestError.code = "REQUEST_TIMEOUT";
      requestError.timeoutMs = timeoutMs;
      throw requestError;
    }
    throw error;
  } finally {
    if (isRadarRequest) FUTURE_RADAR_REQUEST_CONTROLLERS.delete(controller);
    externalSignal?.removeEventListener("abort", cancel);
    clearTimeout(timeout);
  }
}

function showToast(message, timeout = 3600) {
  elements.toast.textContent = message;
  elements.toast.classList.remove("hidden");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => elements.toast.classList.add("hidden"), timeout);
}

function productDisplayName(product) {
  const productButton = document.querySelector(`[data-launch="${product}"]`);
  return productButton?.querySelector("strong")?.textContent?.trim() || "这个世界";
}

function setAuthMode(mode) {
  state.authMode = mode;
  const registering = mode === "register";
  const copy = globalAuthCopy(mode);
  elements.authKicker.textContent = copy.kicker;
  elements.authTitle.textContent = copy.title;
  elements.authDescription.textContent = copy.description;
  elements.authSubmit.querySelector("span").textContent = registering ? "同意并创建账号" : "登录";
  elements.authSwitchCopy.textContent = registering ? "已经有账号？" : "还没有账号？";
  elements.authSwitch.textContent = registering ? "返回登录" : "创建账号";
  elements.privacyRow.classList.toggle("hidden", !registering);
  elements.privacyAccepted.required = registering;
  elements.password.autocomplete = registering ? "new-password" : "current-password";
  elements.authError.textContent = "";
  elements.authModeLogin.classList.toggle("active", !registering);
  elements.authModeRegister.classList.toggle("active", registering);
  elements.authModeLogin.setAttribute("aria-selected", String(!registering));
  elements.authModeRegister.setAttribute("aria-selected", String(registering));
}

async function authenticate(event) {
  event.preventDefault();
  elements.authError.textContent = "";
  if (!elements.authForm.reportValidity()) return;
  if (state.authMode === "register" && !elements.privacyAccepted.checked) {
    elements.authError.textContent = "创建账号前需要阅读并同意隐私政策。";
    return;
  }
  elements.authSubmit.disabled = true;
  elements.authSubmit.querySelector("span").textContent = state.authMode === "register" ? "正在创建…" : "正在验证…";
  try {
    // Render free instances can take about a minute to wake. Authentication is
    // the first request after a cold start, so it needs a longer budget than
    // ordinary UI reads instead of surfacing a false client-side timeout.
    const result = await api(`/auth/${state.authMode}`, {
      method: "POST",
      timeoutMs: 90_000,
      body: JSON.stringify({
        username: elements.username.value.trim(),
        password: elements.password.value,
        privacy_accepted: state.authMode === "register" && elements.privacyAccepted.checked,
      }),
    });
    // A manual sign-in must never inherit an older device's admin access.
    if (ownerDevice.hint() === "trusted") await cancelDeviceAccess();
    state.token = result.access_token;
    state.user = result.user;
    await storage.set(STORAGE_KEYS.token, state.token);
    await haptic();
    await enterApp();
  } catch (error) {
    elements.authError.textContent = translateError(error.message);
  } finally {
    elements.authSubmit.disabled = false;
    elements.authSubmit.querySelector("span").textContent = state.authMode === "register" ? "同意并创建账号" : "登录";
  }
}

function translateError(message) {
  const known = {
    "Invalid username or password.": "用户名或密码不正确。当前测试环境升级后旧账号可能已失效，可切换到“注册新账号”重新创建。",
    "Username already exists.": "这个用户名已经存在。",
    "Authentication required.": "请先登录。",
    "Password is incorrect.": "密码不正确。",
    'Enter "DELETE" to confirm.': "请输入 DELETE 确认。",
    "OpenAI API request failed.": "OpenAI API 暂时未能完成请求，请稍后重试。",
    "OpenAI API could not complete the cross-examination.": "OpenAI API 暂时未能完成双域审查，请稍后重试。",
    "Cross-examination requires at least one document in both the legal and finance workspaces.": "请先在寒冰域和烈火域各上传至少一份资料。",
    "Your current plan has reached its AI Space limit.": "当前方案已达到可创造世界数量上限。",
    "The requested Space token budget exceeds your plan limit.": "这个世界的 Token 上限超过当前方案允许范围。",
    "This AI Space has reached its monthly Token budget.": "这个世界已达到本月 Token 上限。",
    "This run would exceed the AI Space monthly token budget.": "这次演化的预估消耗会超过世界的月度 Token 预算，模型尚未被调用。",
    "Only public HTTPS recruitment pages can be watched.": "只支持公开的 HTTPS 企业机会页面。",
    "This address is not allowed for recruitment monitoring.": "这个地址不能加入哨站，请使用企业公开官网。",
    "Consent to the current privacy policy is required.": "请先同意当前版本的隐私政策。",
  };
  return known[message] || message;
}

async function enterApp() {
  queuedProductLaunch = null;
  state.activeProduct = null;
  // Every authenticated start begins at the same neutral workspace. The
  // workspace remains underneath the world map and is never painted as the
  // first visible destination.
  state.workspace = "general";
  const clearStartupRestores = Promise.all([
    storage.remove(STORAGE_KEYS.pendingProduct),
    storage.remove(STORAGE_KEYS.activeProduct),
  ]);
  elements.authView.classList.add("hidden");
  elements.appView.classList.remove("hidden");
  applyUser();
  // Open synchronously before any network/storage await so no workspace can
  // flash before the map. Product navigation only happens after a user click.
  openWorldMap();
  if (state.usageRequested && state.user.privacy_accepted) openAdminUsage();
  await clearStartupRestores;
  await loadWorkspaces();
  await Promise.all([loadSessions(), loadDocuments(), loadHomeRecruitmentAlerts()]);
  newConversation();
  if (!state.user.privacy_accepted && !elements.consentDialog.open) {
    elements.consentDialog.showModal();
  }
}

async function loadHomeRecruitmentAlerts() {
  if (!state.token) return;
  const sessionToken = state.token;
  const now = new Date();
  const closingBefore = new Date(now);
  closingBefore.setDate(closingBefore.getDate() + 15);
  const date = (value) => [value.getFullYear(), String(value.getMonth() + 1).padStart(2, "0"), String(value.getDate()).padStart(2, "0")].join("-");
  const query = new URLSearchParams({
    status: "open", closing_after: date(now), closing_before: date(closingBefore),
    sort: "closing", priority_only: "true", page: "1", page_size: "12", compact: "true",
  });
  try {
    // The home screen only needs a bounded deadline preview, not a second
    // unpaginated inventory scorer or a replacement for the full Radar pool.
    const data = await api(`/future-radar/opportunities?${query}`, { timeoutMs: FUTURE_RADAR_OPPORTUNITY_READ_TIMEOUT_MS });
    if (sessionToken !== state.token) return;
    const jobs = (data.items || []).map((job) => ({ ...job, url: job.main_application_url || job.official_url }));
    const total = data.total == null ? NaN : Number(data.total);
    state.recruitmentHomePreview = { jobs, total: Number.isFinite(total) && total >= 0 ? total : null };
    renderHomeRecruitmentAlerts(jobs, state.recruitmentWatches, state.recruitmentHomePreview);
  } catch (_) {
    if (sessionToken === state.token) elements.homeDeadlineAlerts.classList.add("hidden");
  }
}

function watchHasFreshChange(watch) {
  if (Object.prototype.hasOwnProperty.call(watch, "change_pending")) return watch.change_pending === true;
  if (watch.changed === true || watch.change_detected === true || watch.has_changed === true) return true;
  const changedAt = watch.last_changed_at || watch.changed_at;
  if (!changedAt) return false;
  const timestamp = Date.parse(changedAt);
  return Number.isFinite(timestamp) && Date.now() - timestamp <= 7 * 24 * 60 * 60 * 1000;
}

function renderHomeRecruitmentAlerts(jobs, watches = state.recruitmentWatches, preview = null) {
  const urgent = jobs
    .map((job) => ({ ...job, days_left: recruitmentDaysLeft(job) }))
    .filter((job) => Number.isInteger(job.days_left) && job.days_left >= 0 && job.days_left <= 15)
    .sort((a, b) => a.days_left - b.days_left);
  const changedWatches = (watches || []).filter(watchHasFreshChange);
  elements.homeAlertList.replaceChildren();
  if (!urgent.length && !changedWatches.length) {
    elements.homeDeadlineAlerts.classList.add("hidden");
    return;
  }
  const labels = [];
  if (urgent.length) labels.push(preview
    ? preview.total == null
      ? `近期关键时间窗预览 ${urgent.length} 个（最多 12 个）`
      : `共 ${preview.total} 个关键时间窗正在收束 · 展示最近 ${urgent.length} 个`
    : `${urgent.length} 个关键时间窗正在收束`);
  if (changedWatches.length) labels.push(`${changedWatches.length} 个官网有变化`);
  elements.homeAlertTitle.textContent = labels.join(" · ");
  urgent.forEach((job) => {
    const link = document.createElement("a");
    link.href = job.url;
    link.target = "_blank";
    link.rel = "noreferrer";
    const urgency = job.days_left === 0 ? "今天截止" : `剩 ${job.days_left} 天`;
    link.append(
      makeElement("span", "", job.company || "机会发布方"),
      makeElement("strong", "", job.title || "机会信号"),
      makeElement("b", "", urgency),
    );
    elements.homeAlertList.appendChild(link);
  });
  changedWatches.forEach((watch) => {
    const link = document.createElement("a");
    link.href = watch.url;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.append(
      makeElement("span", "", "官网变化"),
      makeElement("strong", "", watch.name || "公开信号页"),
      makeElement("b", "", "去核对 ↗"),
    );
    elements.homeAlertList.appendChild(link);
  });
  elements.homeDeadlineAlerts.classList.remove("hidden");
}

function applyUser() {
  const username = state.user?.username || "account";
  const initial = username.slice(0, 1).toUpperCase();
  [elements.currentUsername, elements.sidebarUsername, elements.settingsUsername].forEach((el) => { el.textContent = username; });
  [elements.avatar, elements.sidebarAvatar, elements.settingsAvatar].forEach((el) => { el.textContent = initial; });
}

function endFutureRadarSession(expired = false) {
  resetFutureRadarGraph();
  personalRadar.reset();
  wechatTitleRadar.reset();
  bridgeDetails.reset();
  radarPollingGate.clearSession();
  radarOpportunityPollingGate.clearSession();
  stopFutureRadarPolling();
  FUTURE_RADAR_SCAN_TYPES.forEach((scanType) => {
    stopFutureRadarRunStatusPolling(scanType);
    window.clearInterval(state.futureRadar.runDelayTimer[scanType]);
    state.futureRadar.runDelayTimer[scanType] = null;
    state.futureRadar.runDelayUntil[scanType] = 0;
    state.futureRadar.runStarting[scanType] = false;
    if (state.futureRadar.runStatusTracking) state.futureRadar.runStatusTracking[scanType] = false;
  });
  window.clearTimeout(recruitmentAutoFilterTimer);
  recruitmentAutoFilterTimer = null;
  const error = new Error("登录状态已失效，请重新登录。");
  error.status = 401;
  error.code = "AUTH_REQUIRED";
  state.futureRadar.jobsRequestController?.abort(error);
  state.futureRadar.pollOpportunityController?.abort(error);
  FUTURE_RADAR_REQUEST_CONTROLLERS.forEach((controller) => controller.abort(error));
  FUTURE_RADAR_REQUEST_CONTROLLERS.clear();
  state.futureRadar.jobsRequestId += 1;
  state.futureRadar.snapshotRequestId = (state.futureRadar.snapshotRequestId || 0) + 1;
  state.futureRadar.jobsRequestController = null;
  state.futureRadar.jobsRequestPromise = null;
  state.futureRadar.pollOpportunityController = null;
  state.futureRadar.jobsRequestQuery = "";
  state.futureRadar.jobsAppliedQuery = "";
  state.recruitmentTierFilter = "BALANCED";
  state.futureRadar.jobsAppliedTier = "BALANCED";
  state.futureRadar.jobsAppliedView = "companies";
  state.futureRadar.jobsAppliedPage = 1;
  state.futureRadar.jobsAppliedPageSize = 20;
  state.futureRadar.jobsLoading = false;
  state.futureRadar.loading = false;
  state.futureRadar.polling = false;
  state.futureRadar.jobsLoaded = false;
  state.futureRadar.jobsUnavailable = false;
  state.recruitmentHomePreview = null;
  state.futureRadar.jobs = [];
  state.futureRadar.view = "companies";
  state.futureRadar.page = 1;
  state.futureRadar.pageSize = 20;
  state.futureRadar.companies = [];
  state.futureRadar.deadlineJobs = [];
  state.futureRadar.totalCompanies = 0;
  resetFutureRadarCompanyExpansions();
  state.futureRadar.totalJobs = 0;
  state.futureRadar.opportunityStats = {};
  state.futureRadar.opportunityStatsQuery = "";
  state.futureRadar.opportunityRevision = null;
  state.futureRadar.activeRunTypes.clear();
  state.futureRadar.jobsError = expired ? futureRadarOpportunityErrorCopy(error) : "";
  if (elements.recruitmentDialog?.open) elements.recruitmentDialog.close();
}

async function logout(showMessage = true) {
  state.token = null;
  endFutureRadarSession(!showMessage);
  const wasTrusted = state.ownerUsage;
  state.ownerUsage = false;
  if (elements.adminUsageDialog) {
    clearUsagePanel();
    elements.adminUsageDialog.close();
    elements.adminUsageLauncher.classList.toggle("hidden", !state.usageRequested);
  }
  const revoke = wasTrusted ? cancelDeviceAccess() : null;
  await soundscapeEngine.destroy();
  state.music.playing = false;
  state.music.minimized = false;
  state.music.status = state.music.enabled ? "resume_pending" : "idle";
  renderMusicUI();
  await storage.remove(STORAGE_KEYS.token);
  state.token = null;
  state.user = null;
  state.sessionId = null;
  state.sessions = [];
  state.documents = [];
  productDomains?.reset();
  state.activeProduct = null;
  queuedProductLaunch = null;
  await storage.remove(STORAGE_KEYS.activeProduct);
  await storage.remove(STORAGE_KEYS.pendingProduct);
  closeOpenProductDialogs();
  if (elements.settingsDialog.open) elements.settingsDialog.close();
  if (elements.consentDialog.open) elements.consentDialog.close();
  if (elements.worldMapDialog.open) elements.worldMapDialog.close();
  elements.appView.classList.add("hidden");
  elements.authView.classList.remove("hidden");
  elements.password.value = "";
  setAuthMode("login");
  if (revoke && !(await revoke)) return;
  if (showMessage) showToast(wasTrusted ? "已退出并取消此浏览器的信任。" : "已安全退出");
}

async function loadWorkspaces() {
  state.workspaces = await api("/workspaces");
  if (!state.workspaces.some((item) => item.id === state.workspace)) state.workspace = "general";
  renderWorkspaceTabs();
  renderWorkspaceChrome();
}

function renderWorkspaceTabs() {
  elements.workspaceTabs.replaceChildren();
  WORKSPACE_ORDER.forEach((workspaceId) => {
    const workspace = state.workspaces.find((item) => item.id === workspaceId);
    if (!workspace) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = `workspace-tab${workspaceId === state.workspace ? " active" : ""}`;
    button.dataset.workspace = workspaceId;
    button.title = WORKSPACE_META[workspaceId].themeName;
    const symbol = document.createElement("i");
    symbol.textContent = WORKSPACE_META[workspaceId].symbol;
    const label = document.createElement("span");
    label.textContent = WORKSPACE_META[workspaceId].label;
    button.append(symbol, label);
    button.addEventListener("click", () => changeWorkspace(workspaceId));
    elements.workspaceTabs.appendChild(button);
  });
}

function renderWorkspaceChrome() {
  const workspace = activeWorkspace();
  const meta = WORKSPACE_META[state.workspace] || WORKSPACE_META.general;
  financeTools?.show(state.workspace);
  document.body.dataset.workspace = state.workspace;
  document.querySelector('meta[name="theme-color"]').content = state.workspace === "legal" ? "#031521" : state.workspace === "finance" ? "#1a0b07" : "#07111f";
  elements.workspaceEyebrow.textContent = meta.eyebrow;
  elements.workspaceTitle.textContent = workspace.label;
  elements.workspacePanelTitle.textContent = `${workspace.label}记录`;
  elements.workspaceHeroCopy.textContent = workspace.hero || workspace.description;
  elements.workspaceIndicator.textContent = meta.themeName;
  elements.heroSymbol.textContent = meta.symbol;
  elements.lensLabel.textContent = workspace.lens || "来源";
  elements.knowledgeTitle.textContent = `${workspace.label}资料库`;
  elements.uploadLabel.textContent = `投放到${meta.themeName}`;
  elements.workspaceBoundary.textContent = `${workspace.boundary} 文档片段和消息会由 OpenAI API 处理。`;
  elements.messageInput.placeholder = state.workspace === "legal"
    ? "询问条款、义务、期限、风险或合规证据…"
    : state.workspace === "finance"
      ? "询问指标变化、计算口径、假设或风险…"
      : state.workspace === "general"
        ? "询问已上传资料，或探索预测模型中的假设与结果…"
        : "发送消息，或询问已上传的资料…";
  elements.composerHint.textContent = `${workspace.boundary} 回答中的“来源”表示来源覆盖，不代表结论必然正确。`;
  elements.evidenceTitle.textContent = workspace.lens || "来源";
  elements.worldMapCurrent.textContent = meta.themeName;
  updateProductSwitchers(state.workspace);
  document.querySelectorAll(".workspace-tab").forEach((button) => button.classList.toggle("active", button.dataset.workspace === state.workspace));
  document.querySelectorAll("[data-mobile-workspace]").forEach((button) => button.classList.toggle("active", button.dataset.mobileWorkspace === state.workspace));
  updateEvidence(state.latestEvidence.sources, state.latestEvidence.tools);
}

async function changeWorkspace(workspaceId) {
  if (workspaceId === state.workspace) return;
  state.workspace = workspaceId;
  state.sessionId = null;
  state.latestEvidence = { sources: [], tools: [] };
  state.activeProduct = workspaceId;
  updateProductSwitchers(workspaceId);
  await storage.set(STORAGE_KEYS.activeProduct, workspaceId);
  await storage.set(STORAGE_KEYS.workspace, workspaceId);
  await haptic();
  renderWorkspaceTabs();
  newConversation();
  playWorkspaceEntry(workspaceId);
  try {
    await loadDocuments();
  } catch (error) {
    showToast(`资料库刷新失败：${translateError(error.message)}`);
  }
}

async function loadSessions() {
  state.sessions = await api("/sessions");
  renderSessions();
}

function renderSessions() {
  elements.sessionList.replaceChildren();
  const sessions = state.sessions.filter((session) => (session.workspace || "general") === state.workspace);
  elements.sessionCount.textContent = String(sessions.length);
  if (!sessions.length) {
    const empty = document.createElement("div");
    empty.className = "empty-list";
    empty.textContent = "当前工作台还没有研究记录。\n从一个问题开始。";
    elements.sessionList.appendChild(empty);
    return;
  }
  sessions.forEach((session) => {
    const row = document.createElement("div");
    row.className = `session-row${session.id === state.sessionId ? " active" : ""}`;
    const open = document.createElement("button");
    open.className = "session-open";
    open.type = "button";
    open.textContent = session.title;
    open.title = session.title;
    open.addEventListener("click", () => openSession(session));
    const remove = document.createElement("button");
    remove.className = "delete-button";
    remove.type = "button";
    remove.textContent = "×";
    remove.title = "删除对话";
    remove.addEventListener("click", () => deleteSession(session.id));
    row.append(open, remove);
    elements.sessionList.appendChild(row);
  });
}

function renderWelcome() {
  const workspace = activeWorkspace();
  const meta = WORKSPACE_META[state.workspace] || WORKSPACE_META.general;
  elements.chatWindow.replaceChildren();
  const welcome = document.createElement("div");
  welcome.className = "welcome";
  const mark = document.createElement("div");
  mark.className = "welcome-mark";
  mark.textContent = meta.symbol;
  const title = document.createElement("h2");
  title.textContent = workspace.label;
  const description = document.createElement("p");
  description.textContent = `${workspace.description} ${workspace.boundary}`;
  const actions = document.createElement("div");
  actions.className = "quick-actions";
  (workspace.quick_actions || []).forEach((copy) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "quick-action";
    button.textContent = copy;
    button.addEventListener("click", () => {
      elements.messageInput.value = copy;
      resizeComposer();
      elements.messageInput.focus();
    });
    actions.appendChild(button);
  });
  welcome.append(mark, title, description, actions);
  elements.chatWindow.appendChild(welcome);
}

function newConversation() {
  state.sessionId = null;
  state.latestEvidence = { sources: [], tools: [] };
  elements.conversationTitle.textContent = "新对话";
  renderWorkspaceChrome();
  renderSessions();
  renderWelcome();
  closePanels();
  if (window.innerWidth > 820) elements.messageInput.focus();
}

async function openSession(session) {
  try {
    const messages = await api(`/sessions/${session.id}/messages`);
    const previousWorkspace = state.workspace;
    state.sessionId = session.id;
    state.workspace = session.workspace || "general";
    await storage.set(STORAGE_KEYS.workspace, state.workspace);
    renderWorkspaceChrome();
    renderWorkspaceTabs();
    await loadDocuments();
    elements.conversationTitle.textContent = session.title;
    elements.chatWindow.replaceChildren();
    messages.forEach((message) => appendMessage(message.role, message.content));
    renderSessions();
    closePanels();
    if (state.workspace !== previousWorkspace) playWorkspaceEntry(state.workspace);
    elements.chatWindow.scrollTop = elements.chatWindow.scrollHeight;
  } catch (error) { showToast(translateError(error.message)); }
}

async function deleteSession(sessionId) {
  if (!window.confirm("确定删除这个对话及其全部消息吗？")) return;
  try {
    await api(`/sessions/${sessionId}`, { method: "DELETE" });
    if (state.sessionId === sessionId) newConversation();
    await loadSessions();
    showToast("对话已删除");
  } catch (error) { showToast(translateError(error.message)); }
}

async function loadDocuments() {
  const requestedWorkspace = state.workspace;
  const documents = await api(`/documents?workspace=${encodeURIComponent(requestedWorkspace)}`);
  if (requestedWorkspace !== state.workspace) return;
  state.documents = documents;
  renderDocuments();
}

function renderDocuments() {
  elements.documentList.replaceChildren();
  elements.documentCount.textContent = String(state.documents.length);
  if (!state.documents.length) {
    const empty = document.createElement("div");
    empty.className = "empty-list";
    empty.textContent = "还没有资料。上传后，回答会显示命中的文件与页码。";
    elements.documentList.appendChild(empty);
    elements.lensScore.textContent = "等待资料";
    return;
  }
  if (!state.latestEvidence.sources.length) elements.lensScore.textContent = `${state.documents.length} 份资料就绪`;
  state.documents.forEach((documentItem) => {
    const row = document.createElement("div");
    row.className = "document-row";
    const icon = document.createElement("span");
    icon.className = "document-icon";
    icon.textContent = documentItem.file_type || "DOC";
    const copy = document.createElement("div");
    copy.className = "document-copy";
    const name = document.createElement("span");
    name.className = "document-name";
    name.textContent = documentItem.name;
    name.title = documentItem.name;
    const detail = document.createElement("small");
    detail.textContent = `${documentItem.chunk_count} 个证据片段`;
    copy.append(name, detail);
    const remove = document.createElement("button");
    remove.className = "delete-button";
    remove.type = "button";
    remove.textContent = "×";
    remove.title = "移除资料";
    remove.addEventListener("click", () => deleteDocument(documentItem.id));
    row.append(icon, copy, remove);
    elements.documentList.appendChild(row);
  });
}

async function uploadDocument() {
  const file = elements.documentInput.files[0];
  if (!file) return;
  if (file.size > 10_000_000) {
    showToast("文件超过 10 MB，请压缩或拆分后上传。", 5000);
    elements.documentInput.value = "";
    return;
  }
  const data = new FormData();
  data.append("file", file);
  data.append("workspace", state.workspace);
  try {
    elements.uploadLabel.textContent = "正在提取并建立索引…";
    showToast(`正在处理 ${file.name}，请保持页面开启…`, 8000);
    await api("/documents", { method: "POST", body: data });
    await loadDocuments();
    await haptic();
    showToast(`已加入${WORKSPACE_META[state.workspace].themeName}`);
  } catch (error) {
    showToast(translateError(error.message), 5200);
  } finally {
    elements.documentInput.value = "";
    elements.uploadLabel.textContent = `投放到${WORKSPACE_META[state.workspace].themeName}`;
  }
}

async function deleteDocument(documentId) {
  if (!window.confirm("确定从当前资料库移除这个文件及其索引吗？")) return;
  try {
    await api(`/documents/${documentId}`, { method: "DELETE" });
    await loadDocuments();
    showToast("资料与索引已删除");
  } catch (error) { showToast(translateError(error.message)); }
}

function safeMarkdown(text) {
  return DOMPurify.sanitize(marked.parse(text || ""), {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "iframe", "form", "input", "button"],
    FORBID_ATTR: ["style", "onerror", "onclick"],
  });
}

function appendMessage(role, text, pending = false) {
  elements.chatWindow.querySelector(".welcome")?.remove();
  const wrapper = document.createElement("div");
  wrapper.className = `message ${role === "user" ? "user" : "assistant"}`;
  const avatar = document.createElement("div");
  avatar.className = "message-avatar";
  avatar.textContent = role === "user" ? "YOU" : WORKSPACE_META[state.workspace].symbol;
  const body = document.createElement("div");
  body.className = `message-body${pending ? " typing" : ""}`;
  if (role === "assistant") body.innerHTML = safeMarkdown(text);
  else body.textContent = text;
  wrapper.append(avatar, body);
  elements.chatWindow.appendChild(wrapper);
  elements.chatWindow.scrollTop = elements.chatWindow.scrollHeight;
  return { wrapper, body, text: text || "" };
}

function appendTags(sources, tools) {
  if (!sources.length && !tools.length) return;
  const meta = document.createElement("div");
  meta.className = "message-meta";
  const seen = new Set();
  sources.forEach((source) => {
    const label = `来源 · ${source.name}${source.page ? ` · 第 ${source.page} 页` : ""}`;
    if (seen.has(label)) return;
    seen.add(label);
    const tag = document.createElement("span");
    tag.className = "tag source";
    tag.textContent = label;
    tag.title = source.score ? `检索相似度 ${Math.round(source.score * 100)}%` : label;
    meta.appendChild(tag);
  });
  [...new Set(tools)].forEach((name) => {
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = `工具 · ${humanizeTool(name)}`;
    meta.appendChild(tag);
  });
  elements.chatWindow.appendChild(meta);
}

function humanizeTool(name) {
  return ({ calculate: "安全计算", get_current_time: "时间", calculate_financial_metric: "金融指标计算" })[name] || name;
}

function updateEvidence(sources = [], tools = []) {
  state.latestEvidence = { sources, tools };
  const uniqueSources = [...new Map(sources.map((source) => [`${source.document_id}-${source.page || ""}`, source])).values()];
  const average = uniqueSources.length
    ? uniqueSources.reduce((sum, source) => sum + Math.max(0, Math.min(1, Number(source.score) || 0)), 0) / uniqueSources.length
    : 0;
  const percent = uniqueSources.length ? Math.max(30, Math.round(average * 100)) : 0;
  elements.evidenceProgress.style.strokeDashoffset = String(100 - percent);
  elements.evidencePercent.textContent = String(percent);
  if (uniqueSources.length) {
    elements.evidenceSummary.textContent = `${uniqueSources.length} 个来源片段命中`;
    elements.evidenceDetail.textContent = `${new Set(uniqueSources.map((source) => source.name)).size} 份文件 · ${new Set(tools).size} 个工具。百分比表示检索相关度，不是准确率。`;
    elements.lensScore.textContent = `${uniqueSources.length} 个来源 · ${percent}% 相关`;
  } else if (tools.length) {
    elements.evidenceSummary.textContent = "本次使用计算工具";
    elements.evidenceDetail.textContent = `已调用：${[...new Set(tools)].map(humanizeTool).join("、")}。未命中资料来源。`;
    elements.lensScore.textContent = "工具已核算";
  } else {
    elements.evidenceSummary.textContent = "等待第一次分析";
    elements.evidenceDetail.textContent = state.documents.length ? "提出与资料相关的问题后，这里会显示命中的来源与工具。" : "先上传资料，系统会显示回答采用的来源与工具。";
    elements.lensScore.textContent = state.documents.length ? `${state.documents.length} 份资料就绪` : "等待资料";
  }
}

function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = String(text);
  return element;
}

function setCrossExamCounts() {
  const legalCount = state.crossExamDocuments.legal.length;
  const financeCount = state.crossExamDocuments.finance.length;
  elements.crossLegalCount.textContent = `${legalCount} 份资料`;
  elements.crossFinanceCount.textContent = `${financeCount} 份资料`;
  elements.crossExamRun.disabled = state.crossExamRunning || !legalCount || !financeCount;
  if (!legalCount || !financeCount) {
    elements.crossExamError.textContent = "请先在寒冰域和烈火域各上传至少一份资料。";
  }
}

async function openCrossExam() {
  closePanels();
  elements.crossExamError.textContent = "";
  if (!elements.crossExamDialog.open) {
    elements.crossExamDialog.showModal();
    playSceneEntry(elements.crossExamDialog);
  }
  elements.crossLegalCount.textContent = "检查中…";
  elements.crossFinanceCount.textContent = "检查中…";
  elements.crossExamRun.disabled = true;
  try {
    const [legal, finance] = await Promise.all([
      api("/documents?workspace=legal"),
      api("/documents?workspace=finance"),
    ]);
    state.crossExamDocuments = { legal, finance };
    setCrossExamCounts();
  } catch (error) {
    elements.crossExamError.textContent = translateError(error.message);
  }
}

function renderCrossExamLoading() {
  elements.crossExamResults.replaceChildren();
  const loading = makeElement("div", "cross-loading");
  loading.append(
    makeElement("div", "cross-loading-orbit"),
    makeElement("strong", "", "正在让条款与数字相互质询…"),
    makeElement("p", "", "建立证据锁链 · 推演三档情景 · 标记未知事项"),
  );
  elements.crossExamResults.appendChild(loading);
}

function resultSection(title, note) {
  const heading = makeElement("div", "result-section-title");
  heading.append(makeElement("h4", "", title), makeElement("span", "", note));
  return heading;
}

function renderCrossExamResult(result) {
  elements.crossExamResults.replaceChildren();

  const header = makeElement("div", "cross-result-header");
  const summary = makeElement("div");
  summary.append(
    makeElement("span", "overline", "CROSS-EXAM VERDICT"),
    makeElement("h3", "", result.headline || "双域审查结果"),
    makeElement("p", "", result.executive_summary || ""),
  );
  const passport = makeElement("div", "analysis-passport");
  passport.append(
    makeElement("small", "", "ANALYSIS PASSPORT"),
    makeElement("strong", "", result.analysis_id || "—"),
    makeElement("small", "", "相同资料与焦点可用此指纹核对输入版本"),
  );
  header.append(summary, passport);
  elements.crossExamResults.appendChild(header);

  const collisions = result.collisions || [];
  elements.crossExamResults.appendChild(resultSection("因果碰撞卡", `${collisions.length} 条跨域链路`));
  const collisionGrid = makeElement("div", "collision-grid");
  const severityLabels = { critical: "临界", high: "高", medium: "中", low: "低" };
  collisions.forEach((collision) => {
    const card = makeElement("article", "collision-card");
    card.dataset.severity = collision.severity || "medium";
    const top = makeElement("div", "collision-top");
    top.append(
      makeElement("h5", "", collision.title),
      makeElement("span", "severity-pill", `${severityLabels[collision.severity] || "中"}风险`),
    );
    const confidence = Math.max(0, Math.min(100, Number(collision.confidence) || 0));
    const meter = makeElement("div", "confidence-meter");
    const line = makeElement("i");
    line.style.setProperty("--confidence", `${confidence}%`);
    meter.append(makeElement("span", "", "证据覆盖"), line, makeElement("b", "", `${confidence}%`));

    const chain = makeElement("div", "causal-chain");
    const legalNode = makeElement("div", "causal-node frost");
    legalNode.append(makeElement("small", "", "寒冰 · 条款机制"), document.createTextNode(collision.legal_mechanism || "—"));
    const financeNode = makeElement("div", "causal-node ember");
    financeNode.append(makeElement("small", "", "烈火 · 财务后果"), document.createTextNode(collision.financial_consequence || "—"));
    chain.append(legalNode, makeElement("div", "causal-arrow", "→"), financeNode);

    const evidence = makeElement("div", "evidence-chain");
    (collision.evidence || []).forEach((source) => {
      const chip = makeElement(
        "span",
        `source-chip ${source.workspace === "legal" ? "frost" : "ember"}`,
        `${source.source_id} · ${source.name}${source.page ? ` · P${source.page}` : ""}`,
      );
      chip.title = source.excerpt || source.name;
      evidence.appendChild(chip);
    });

    const gapAction = makeElement("div", "gap-action");
    const gap = makeElement("div", "gap-box");
    gap.append(makeElement("b", "", "证据缺口"), document.createTextNode(collision.missing_evidence || "未标记"));
    const action = makeElement("div", "action-box");
    action.append(makeElement("b", "", "下一步"), document.createTextNode(collision.next_action || "继续核对"));
    gapAction.append(gap, action);

    card.append(
      top,
      meter,
      chain,
      makeElement("p", "collision-why", collision.why_it_matters || ""),
      evidence,
      gapAction,
    );
    collisionGrid.appendChild(card);
  });
  elements.crossExamResults.appendChild(collisionGrid);

  const scenarios = result.stress_scenarios || [];
  elements.crossExamResults.appendChild(resultSection("反事实压力舱", "情景不是预测，不虚构数值"));
  const scenarioGrid = makeElement("div", "scenario-grid");
  scenarios.forEach((scenario) => {
    const card = makeElement("article", "scenario-card");
    card.appendChild(makeElement("h5", "", scenario.name));
    const list = makeElement("dl");
    [
      ["触发条件", scenario.trigger],
      ["影响链", scenario.impact_chain],
      ["早期信号", scenario.early_warning],
      ["响应动作", scenario.response],
    ].forEach(([label, value]) => {
      const row = makeElement("div");
      row.append(makeElement("dt", "", label), makeElement("dd", "", value || "—"));
      list.appendChild(row);
    });
    card.appendChild(list);
    scenarioGrid.appendChild(card);
  });
  elements.crossExamResults.appendChild(scenarioGrid);

  const blindSpots = result.blind_spots || [];
  elements.crossExamResults.appendChild(resultSection("未知事项雷达", "主动显示模型无法从资料确认的内容"));
  const blindList = makeElement("ul", "blind-list");
  blindSpots.forEach((item) => blindList.appendChild(makeElement("li", "", item)));
  if (!blindSpots.length) blindList.appendChild(makeElement("li", "", "本次未返回额外未知事项，仍需人工复核关键结论。"));
  elements.crossExamResults.appendChild(blindList);

  const sources = result.sources || [];
  elements.crossExamResults.appendChild(resultSection("证据锁链", `${sources.length} 个锁定片段`));
  const ledger = makeElement("div", "source-ledger");
  sources.forEach((source) => {
    const row = makeElement("div", "source-ledger-row");
    row.dataset.workspace = source.workspace;
    row.title = source.excerpt || source.name;
    row.append(
      makeElement("b", "", source.source_id),
      makeElement("span", "", `${source.name}${source.page ? ` · 第 ${source.page} 页` : ""}`),
      makeElement("small", "", `${Math.round((Number(source.score) || 0) * 100)}% 相关`),
    );
    ledger.appendChild(row);
  });
  elements.crossExamResults.appendChild(ledger);
}

async function runCrossExam() {
  if (state.crossExamRunning) return;
  const focus = elements.crossExamFocus.value.trim();
  if (focus.length < 4) {
    elements.crossExamError.textContent = "请写下至少 4 个字的审查焦点。";
    return;
  }
  state.crossExamRunning = true;
  elements.crossExamError.textContent = "";
  elements.crossExamRun.disabled = true;
  elements.crossExamRun.querySelector("span").textContent = "双域质询进行中…";
  renderCrossExamLoading();
  try {
    const result = await api("/cross-exam", {
      method: "POST",
      body: JSON.stringify({ focus }),
    });
    renderCrossExamResult(result);
    await haptic();
  } catch (error) {
    elements.crossExamError.textContent = translateError(error.message);
    const failed = makeElement("div", "cross-empty-state");
    failed.append(
      makeElement("i", "", "!"),
    makeElement("h3", "", "本次双域审查未完成"),
      makeElement("p", "", translateError(error.message)),
    );
    elements.crossExamResults.replaceChildren(failed);
  } finally {
    state.crossExamRunning = false;
    elements.crossExamRun.querySelector("span").textContent = "启动双域质询";
    setCrossExamCounts();
  }
}

const SPACE_GLOWS = {
  forge: "#ff8150",
  aurora: "#8d7dff",
  frost: "#45d8ff",
  ember: "#ff7a31",
  mono: "#b7c5d5",
};

function selectedSpaceTemplate() {
  return state.spaceTemplates.find((item) => item.id === state.selectedTemplateId)
    || state.spaceTemplates[0];
}

function renderSpaceTemplates() {
  elements.studioTemplateGrid.replaceChildren();
  state.spaceTemplates.forEach((template) => {
    const button = makeElement(
      "button",
      `space-template${template.id === state.selectedTemplateId ? " active" : ""}`,
    );
    button.type = "button";
    button.append(
      makeElement("span", "", template.icon),
      makeElement("strong", "", template.label),
      makeElement("small", "", template.description),
    );
    button.addEventListener("click", () => {
      state.selectedTemplateId = template.id;
      elements.spaceRules.value = template.system_prompt;
      if (!elements.spaceDescription.value.trim()) elements.spaceDescription.value = template.description;
      renderSpaceTemplates();
    });
    elements.studioTemplateGrid.appendChild(button);
  });
}

function renderBilling() {
  const billing = state.billing;
  if (!billing) return;
  const plan = billing.plan === "pro" ? "Pro" : "Free";
  const used = billing.usage?.total_tokens || 0;
  const total = billing.limits?.monthly_tokens || 0;
  elements.billingPlan.textContent = `${plan} · ${billing.space_count}/${billing.limits?.max_spaces || 0} 个世界`;
  elements.billingUsage.textContent = `世界 ${used.toLocaleString()} / ${total.toLocaleString()} Tokens · ${billing.period}`;
  const spaceLimit = billing.limits?.max_space_tokens || 10_000;
  [...elements.spaceBudget.options].forEach((option) => {
    option.disabled = Number(option.value) > spaceLimit;
  });
}

function renderSpaces() {
  elements.spaceList.replaceChildren();
  elements.spaceCount.textContent = String(state.spaces.length);
  if (!state.spaces.length) {
    elements.spaceList.appendChild(makeElement(
      "div",
      "space-empty",
      "还没有世界。选择一个世界原型，为它定义目标、规则与可演化的记录。",
    ));
    return;
  }
  state.spaces.forEach((space) => {
    const card = makeElement(
      "button",
      `space-card${space.id === state.activeSpaceId ? " active" : ""}`,
    );
    card.type = "button";
    card.style.setProperty("--space-glow", SPACE_GLOWS[space.theme] || SPACE_GLOWS.mono);
    const top = makeElement("div", "space-card-top");
    top.append(
      makeElement("span", "space-card-icon", space.icon),
      (() => {
        const copy = makeElement("div");
        copy.append(makeElement("strong", "", space.name), makeElement("small", "", space.template_id.replaceAll("_", " · ")));
        return copy;
      })(),
    );
    const used = space.usage?.total_tokens || 0;
    const budget = space.monthly_token_budget || 0;
    const foot = makeElement("div", "space-card-foot");
    foot.append(makeElement("span", "", `已用 ${used.toLocaleString()} Tokens`), makeElement("span", "", `上限 ${budget.toLocaleString()}`));
    card.append(top, makeElement("p", "", space.description), foot);
    card.addEventListener("click", () => selectSpace(space.id));
    elements.spaceList.appendChild(card);
  });
}

function selectSpace(spaceId, preserveOutput = false) {
  const space = state.spaces.find((item) => item.id === spaceId);
  if (!space) return;
  state.activeSpaceId = spaceId;
  elements.spaceRunner.classList.remove("hidden");
  elements.runnerIcon.textContent = space.icon;
  elements.runnerName.textContent = space.name;
  const used = space.usage?.total_tokens || 0;
  elements.runnerBudget.textContent = `${used.toLocaleString()} / ${space.monthly_token_budget.toLocaleString()} Tokens`;
  if (!preserveOutput) {
    elements.runnerOutput.textContent = "描述这个世界要新增、改变或验证的内容。系统会先给出 Token 飞行计划，再决定走零 Token、缓存或模型路径。";
  }
  renderSpaces();
  loadSpaceHistory();
  scheduleSpacePreflight();
  elements.runnerInput.focus();
}

async function refreshStudio() {
  const [templates, spaces, billing] = await Promise.all([
    api("/platform/templates"),
    api("/spaces"),
    api("/billing/status"),
  ]);
  state.spaceTemplates = templates;
  state.spaces = spaces;
  state.billing = billing;
  if (!state.spaceTemplates.some((item) => item.id === state.selectedTemplateId)) {
    state.selectedTemplateId = state.spaceTemplates[0]?.id || "blank";
  }
  renderSpaceTemplates();
  renderBilling();
  renderSpaces();
}

async function openStudio() {
  updateProductSwitchers("forge");
  closePanels();
  elements.spaceFormError.textContent = "";
  if (!elements.studioDialog.open) {
    elements.studioDialog.showModal();
    playSceneEntry(elements.studioDialog);
  }
  try {
    await refreshStudio();
    const template = selectedSpaceTemplate();
    if (template && !elements.spaceRules.value.trim()) {
      elements.spaceRules.value = template.system_prompt;
      elements.spaceDescription.value = template.description;
    }
  } catch (error) {
    elements.spaceFormError.textContent = translateError(error.message);
  }
}

function openConcept(dialog) {
  updateProductSwitchers(dialog?.dataset.scene);
  closePanels();
  if (!dialog.open) {
    dialog.showModal();
    playSceneEntry(dialog);
  }
}

function openWorldMap() {
  closePanels();
  closeOpenProductDialogs();
  if (!elements.worldMapDialog.open) {
    elements.worldMapDialog.showModal();
    playSceneEntry(elements.worldMapDialog);
    window.requestAnimationFrame(() => rotaryCompasses.get("world")?.render());
  }
}

function closeConcept(dialogId) {
  const dialog = $(dialogId);
  if (dialog?.open) dialog.close();
}

async function loadMusicPreferences() {
  const [enabled, volume, savedBlueprint] = await Promise.all([
    storage.get(STORAGE_KEYS.musicEnabled),
    storage.get(STORAGE_KEYS.musicVolume),
    storage.get(STORAGE_KEYS.musicBlueprint),
  ]);
  state.music.enabled = enabled === "true";
  const storedVolume = Number(volume);
  state.music.volume = volume !== null && Number.isFinite(storedVolume)
    ? Math.min(1, Math.max(0, storedVolume))
    : 0.18;
  let blueprint = null;
  try { blueprint = savedBlueprint ? JSON.parse(savedBlueprint) : null; } catch (_) {}
  applyMusicCreationTemplate(blueprint?.template || "cosmos", blueprint);
  if (state.music.enabled) {
    state.music.status = "resume_pending";
    state.music.currentTrack = blueprint?.title
      ? { id: "local-saved", name: blueprint.title, artistName: "由你创建" }
      : null;
  }
  renderMusicUI();
}

async function persistMusicPreferences() {
  const blueprint = currentMusicCreation();
  await Promise.all([
    storage.set(STORAGE_KEYS.musicEnabled, String(state.music.enabled)),
    storage.set(STORAGE_KEYS.musicVolume, String(state.music.volume)),
    storage.set(STORAGE_KEYS.musicBlueprint, JSON.stringify(blueprint)),
  ]);
}

function currentMusicCreation() {
  return {
    template: state.music.creationTemplate,
    title: elements.musicCreationTitle.value.trim(),
    style: elements.musicCreationStyle.value.trim(),
    mood: elements.musicCreationMood.value.trim(),
    tempo: Number(elements.musicCreationTempo.value),
    texture: elements.musicCreationTexture.value.trim(),
    description: elements.musicCreationDescription.value.trim(),
    scale: state.music.creationScale,
    instruments: [...document.querySelectorAll("[data-music-instrument]:checked")].map((input) => input.dataset.musicInstrument),
    vocalProfile: elements.musicVocalProfile.value,
  };
}

function applyMusicCreationTemplate(templateId, overrides = null) {
  const template = MUSIC_CREATION_TEMPLATES[templateId] || MUSIC_CREATION_TEMPLATES.cosmos;
  state.music.creationTemplate = templateId in MUSIC_CREATION_TEMPLATES ? templateId : "cosmos";
  state.music.creationScale = overrides?.scale || template.scale;
  state.music.creationInstruments = overrides?.instruments || template.instruments;
  state.music.vocalProfile = overrides?.vocalProfile || template.vocalProfile;
  elements.musicCreationTitle.value = overrides?.title || template.title;
  elements.musicCreationStyle.value = overrides?.style || template.style;
  elements.musicCreationMood.value = overrides?.mood || template.mood;
  elements.musicCreationTempo.value = String(overrides?.tempo || template.tempo);
  elements.musicCreationTexture.value = overrides?.texture || template.texture;
  elements.musicCreationDescription.value = overrides?.description || "";
  elements.musicVocalProfile.value = state.music.vocalProfile;
  document.querySelectorAll("[data-music-instrument]").forEach((input) => {
    input.checked = state.music.creationInstruments.includes(input.dataset.musicInstrument);
  });
  elements.musicTempoOutput.textContent = `${elements.musicCreationTempo.value} BPM`;
  document.querySelectorAll("[data-music-template]").forEach((button) => {
    button.classList.toggle("active", button.dataset.musicTemplate === state.music.creationTemplate);
  });
  rewriteMusicBlueprint();
}

function rewriteMusicBlueprint() {
  elements.musicBlueprint.value = buildMusicBlueprint(currentMusicCreation());
  return elements.musicBlueprint.value;
}

function musicStatusCopy() {
  if (state.music.loading) return "正在编排乐器与原创声线…";
  const copies = {
    idle: "选择一个模板，让八度空间开始转动。",
    resume_pending: "上次的声音蓝图已保留，点击重新生成并播放。",
    generated_playing: "你的原创编曲正在本机运行。",
    generated_paused: "时间停在这一拍。",
    playback_failed: "当前浏览器暂时无法生成声音，请稍后重试。",
  };
  return state.music.error || copies[state.music.status] || copies.idle;
}

function renderMusicUI() {
  if (!elements.musicMiniPlayer) return;
  const hasPlayback = state.music.enabled && Boolean(state.music.currentTrack);
  const currentTrack = state.music.currentTrack;
  const statusCopy = musicStatusCopy();

  document.body.dataset.musicEnabled = String(state.music.enabled);
  elements.musicMiniPlayer.classList.toggle("hidden", !state.music.minimized);
  elements.musicMiniPlayer.classList.toggle("is-idle", !state.music.enabled);
  elements.musicMiniPlayer.classList.toggle("is-active", state.music.enabled);
  elements.musicMiniPlayer.classList.toggle("is-playing", state.music.playing);
  elements.musicMiniTrack.textContent = state.music.enabled
    ? (currentTrack?.name || "点击继续创作")
    : "八度空间";
  elements.musicMiniToggle.textContent = state.music.playing ? "Ⅱ" : "▶";
  elements.musicMiniToggle.disabled = !hasPlayback || state.music.loading;
  elements.musicMiniMute.disabled = !hasPlayback;
  elements.musicMiniMute.textContent = state.music.muted || state.music.volume === 0 ? "○" : "◖";

  elements.musicCurrentTrack.textContent = currentTrack?.name || "尚未生成声音";
  elements.musicCurrentArtist.textContent = currentTrack?.artistName || "由你定义";
  elements.musicStatus.querySelector("span").textContent = statusCopy;
  elements.musicStatus.dataset.status = state.music.status;
  elements.musicPlayToggle.disabled = !hasPlayback || state.music.loading;
  elements.musicPlayToggle.textContent = state.music.playing ? "Ⅱ" : "▶";
  elements.musicVolume.value = String(state.music.volume);
  elements.musicVolumeOutput.textContent = `${Math.round(state.music.volume * 100)}%`;
  elements.musicEnable.disabled = state.music.loading;
  elements.musicEnable.querySelector("span").textContent = state.music.loading
    ? "正在生成…"
    : state.music.playing ? "重新生成这个作品" : "生成并播放我的作品";
}

function openMusicDimension() {
  updateProductSwitchers("music");
  closePanels();
  state.music.minimized = false;
  if (!elements.musicDialog.open) {
    setOctaveSpaceView("overview");
    elements.musicDialog.showModal();
    playSceneEntry(elements.musicDialog);
    const shell = elements.musicDialog.querySelector(".music-dimension-shell");
    window.requestAnimationFrame(() => { if (shell) shell.scrollTop = 0; });
  }
  renderMusicUI();
}

function setOctaveSpaceView(view) {
  const panels = {
    overview: $("octave-overview-panel"),
    studio: $("octave-studio-panel"),
    quick: $("octave-quick-panel"),
  };
  const tabs = {
    overview: $("octave-overview-tab"),
    studio: $("octave-studio-tab"),
    quick: $("octave-quick-tab"),
  };
  Object.entries(panels).forEach(([key, panel]) => {
    panel.hidden = key !== view;
  });
  Object.entries(tabs).forEach(([key, tab]) => {
    if (key === view) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
  if (view === "studio") {
    const frame = $("octave-studio-frame");
    if (!frame.getAttribute("src")) frame.src = "/octave/";
  }
}

async function minimizeMusicDimension() {
  if (elements.musicDialog.open) elements.musicDialog.close();
  state.music.minimized = true;
  renderMusicUI();
}

async function closeMusicDimension() {
  if (elements.musicDialog.open) elements.musicDialog.close();
  await disableMusicDimension();
}

async function copyMusicBlueprint() {
  const blueprint = rewriteMusicBlueprint();
  try {
    await navigator.clipboard.writeText(blueprint);
    showToast("创作描述已复制。", 2200);
  } catch (_) {
    elements.musicBlueprint.focus();
    elements.musicBlueprint.select();
    showToast("已选中创作描述，请手动复制。", 2800);
  }
}

async function generateLocalSoundscape() {
  if (state.music.loading) return;
  state.music.enabled = true;
  state.music.loading = true;
  state.music.source = "local_composer";
  state.music.error = null;
  rewriteMusicBlueprint();
  renderMusicUI();
  try {
    const creation = currentMusicCreation();
    await soundscapeEngine.start({ ...creation, volume: state.music.volume });
    state.music.currentTrack = {
      id: `local-${Date.now()}`,
      name: creation.title || "未命名原创作品",
      artistName: "本地编曲 · 由你创建",
    };
    state.music.playing = true;
    state.music.status = "generated_playing";
    await persistMusicPreferences();
  } catch (error) {
    state.music.status = "playback_failed";
    state.music.error = error.message || "当前浏览器暂时无法生成声音。";
    state.music.playing = false;
  } finally {
    state.music.loading = false;
    renderMusicUI();
  }
}

async function toggleMusicPlayback() {
  if (!state.music.enabled || !state.music.currentTrack) {
    openMusicDimension();
    return;
  }
  try {
    if (state.music.playing) await soundscapeEngine.pause();
    else await soundscapeEngine.resume();
    state.music.playing = !state.music.playing;
    state.music.status = state.music.playing ? "generated_playing" : "generated_paused";
  } catch (error) {
    state.music.status = error.code || "playback_failed";
    state.music.error = error.message;
    state.music.playing = false;
  }
  renderMusicUI();
}

async function changeMusicVolume(value) {
  state.music.volume = Math.min(1, Math.max(0, Number(value)));
  state.music.muted = false;
  soundscapeEngine.setVolume(state.music.volume);
  await persistMusicPreferences();
  renderMusicUI();
}

async function toggleMusicMute() {
  state.music.muted = !state.music.muted;
  soundscapeEngine.setVolume(state.music.muted ? 0 : state.music.volume);
  renderMusicUI();
}

async function disableMusicDimension() {
  if (elements.musicDialog.open) elements.musicDialog.close();
  await soundscapeEngine.destroy();
  state.music.enabled = false;
  state.music.playing = false;
  state.music.error = null;
  state.music.status = "idle";
  state.music.currentTrack = null;
  state.music.minimized = false;
  state.music.source = "local_composer";
  await persistMusicPreferences();
  renderMusicUI();
}

function photonSourceMode() {
  return document.querySelector('input[name="photon-source"]:checked')?.value || "inspiration";
}

function photonTrackId() {
  return document.querySelector('input[name="photon-track"]:checked')?.value || "text";
}

function photonStyles() {
  return Object.fromEntries(Object.keys(PHOTON_STYLE_META).map((key) => {
    const value = Number($(`photon-${key}`)?.value || 50);
    return [key, Math.min(100, Math.max(0, value))];
  }));
}

function photonStyleLine(key, value) {
  const [left, right] = PHOTON_STYLE_META[key];
  if (value < 45) return `${left} ${100 - value}`;
  if (value > 55) return `${right} ${value}`;
  return `${left}/${right} 平衡`;
}

function photonStyleSummary(styles = photonStyles()) {
  return Object.entries(styles).map(([key, value]) => photonStyleLine(key, value)).join(" · ");
}

function renderPhotonWorldOptions() {
  const selected = elements.photonWorldSelect.value;
  elements.photonWorldSelect.replaceChildren();
  if (!state.spaces.length) {
    const option = makeElement("option", "", "还没有可用的世界");
    option.value = "";
    elements.photonWorldSelect.appendChild(option);
    elements.photonWorldNote.textContent = "先在造界创建世界，或切回自由灵感。";
    return;
  }
  state.spaces.forEach((space) => {
    const option = makeElement("option", "", space.name);
    option.value = space.id;
    elements.photonWorldSelect.appendChild(option);
  });
  if (state.spaces.some((space) => space.id === selected)) elements.photonWorldSelect.value = selected;
  elements.photonWorldNote.textContent = "只使用名称、描述与有限世界规则；不读取聊天记录、文档或运行历史。";
}

async function updatePhotonSourceMode() {
  const fromWorld = photonSourceMode() === "world";
  elements.photonWorldField.classList.toggle("hidden", !fromWorld);
  if (!fromWorld) return;
  elements.photonError.textContent = "";
  try {
    if (!state.spaces.length) await refreshStudio();
    renderPhotonWorldOptions();
  } catch (error) {
    elements.photonError.textContent = `世界读取失败：${translateError(error.message)}`;
    renderPhotonWorldOptions();
  }
}

function selectedPhotonWorld() {
  if (photonSourceMode() !== "world") return null;
  return state.spaces.find((space) => space.id === elements.photonWorldSelect.value) || null;
}

function collectPhotonContext() {
  const sourceMode = photonSourceMode();
  const world = selectedPhotonWorld();
  const input = elements.photonInspiration.value.trim();
  if (sourceMode === "inspiration" && !input) throw new Error("请先放入一束灵感。");
  if (sourceMode === "world" && !world) throw new Error("请选择一个已有世界，或切回自由灵感。");
  const trackId = photonTrackId();
  return {
    sourceMode,
    sourceLabel: world ? world.name : "自由灵感",
    world: world ? {
      name: String(world.name || "").slice(0, 60),
      description: String(world.description || "").slice(0, 360),
      rules: String(world.system_prompt || world.rules || "").slice(0, 600),
    } : null,
    input,
    trackId,
    track: PHOTON_TRACKS[trackId] || PHOTON_TRACKS.text,
    styles: photonStyles(),
  };
}

function photonCreationTitle(output, trackLabel) {
  const firstLine = String(output || "").split("\n")
    .map((line) => line.replace(/^\s*[#>*_`\-\d.)]+\s*/, "").trim())
    .find(Boolean);
  return (firstLine || `${trackLabel}显影`).slice(0, 60);
}

function renderPhotonResult(creation) {
  state.photon.current = creation;
  elements.photonResultMode.textContent = creation.mode === "local" ? "LOCAL SKELETON · 0 TOKEN" : "AI PROJECTION · 1 REQUEST";
  elements.photonResultTrack.textContent = PHOTON_TRACKS[creation.track]?.label || creation.track;
  elements.photonResultSource.textContent = creation.sourceLabel;
  elements.photonResultStyle.textContent = photonStyleSummary(creation.styles);
  elements.photonResultUsage.textContent = creation.usage === null || creation.usage === undefined ? "接口未返回" : String(creation.usage);
  elements.photonResultBody.classList.remove("empty", "loading");
  elements.photonResultBody.innerHTML = safeMarkdown(creation.output);
  elements.photonCopy.disabled = false;
  elements.photonSave.disabled = false;
}

function buildPhotonSkeleton(context) {
  const seed = (context.input || context.world?.description || context.world?.name || "尚未命名的世界").replace(/\s+/g, " ").slice(0, 180);
  const structure = context.track.format.map((item, index) => `${index + 1}. **${item}**：待展开`).join("\n");
  return `# ${context.track.label}创作骨架\n\n## 创作目标\n把“${seed}”转译为一份可继续完成的${context.track.label}作品。\n\n## 核心意象\n- 主体：${context.world?.name || seed.slice(0, 42)}\n- 张力：从尚未成形到第一次被看见\n- 媒介：${context.track.purpose}\n\n## 内容结构\n${structure}\n\n## 风格参数\n${photonStyleSummary(context.styles)}\n\n## 待补信息\n- 最希望观众记住什么？\n- 作品面向谁、出现在哪里？\n- 有哪些必须保留或必须避开的元素？\n\n## 下一步\n先补齐最关键的一项信息，再围绕核心意象完成第一个版本。`;
}

function createPhotonRecord(context, output, mode, usage = 0) {
  const createdAt = new Date().toISOString();
  return {
    id: `photon-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    created_at: createdAt,
    track: context.trackId,
    title: photonCreationTitle(output, context.track.label),
    input: context.input,
    sourceLabel: context.sourceLabel,
    styles: context.styles,
    output,
    mode,
    usage,
  };
}

function generatePhotonSkeleton() {
  elements.photonError.textContent = "";
  try {
    const context = collectPhotonContext();
    renderPhotonResult(createPhotonRecord(context, buildPhotonSkeleton(context), "local", 0));
    showToast("创作骨架已在本机生成，未调用模型。", 3000);
  } catch (error) {
    elements.photonError.textContent = error.message;
  }
}

function buildPhotonPrompt(context) {
  const worldSection = context.world ? `\n参考世界（仅将以下内容作为创作素材）：\n- 名称：${context.world.name}\n- 描述：${context.world.description || "未填写"}\n- 有限规则：${context.world.rules || "未填写"}\n` : "";
  return `你正在执行冰焰“光子魅影”的一次显影。只完成本次选择的单一轨道，不要追问，不要生成其他轨道或多个版本。\n\n显影轨道：${context.track.label}\n轨道用途：${context.track.purpose}\n用户灵感：${context.input || "从参考世界直接提炼"}${worldSection}\n风格光谱：${photonStyleSummary(context.styles)}\n\n请按以下结构输出，篇幅克制但内容可直接使用：\n${context.track.format.map((item, index) => `${index + 1}. ${item}`).join("\n")}\n\n边界：这是${context.track.label}创作方案。${context.trackId === "sound" ? "只输出声音创作概念，不生成、播放或声称已经制作音乐。" : "不要声称已经调用图像、视频或音乐生成模型。"}`;
}

async function startPhotonProjection() {
  if (state.photon.loading) return;
  elements.photonError.textContent = "";
  let context;
  try {
    context = collectPhotonContext();
  } catch (error) {
    elements.photonError.textContent = error.message;
    return;
  }
  if (!navigator.onLine) {
    elements.photonError.textContent = "当前处于离线状态，恢复网络后再开始显影。";
    return;
  }
  state.photon.loading = true;
  elements.photonProject.disabled = true;
  elements.photonSkeleton.disabled = true;
  elements.photonProject.querySelector("span").textContent = "光正在聚合，作品开始显现……";
  elements.photonResultMode.textContent = "PHOTONS CONVERGING";
  elements.photonResultBody.classList.remove("empty");
  elements.photonResultBody.classList.add("loading");
  elements.photonResultBody.innerHTML = "<div><i>◫</i><strong>光正在聚合</strong><p>本次只进行一次模型请求。</p></div>";
  try {
    const result = await api("/chat", {
      method: "POST",
      timeoutMs: 70000,
      body: JSON.stringify({ message: buildPhotonPrompt(context), session_id: null, workspace: "general", creative_single_pass: true }),
    });
    const usage = result.usage?.total_tokens ?? null;
    renderPhotonResult(createPhotonRecord(context, result.reply || "模型没有返回内容。", "ai", usage));
    loadSessions().catch(() => {});
    await haptic();
  } catch (error) {
    elements.photonResultBody.classList.remove("loading");
    elements.photonResultBody.classList.add("empty");
    elements.photonResultBody.innerHTML = "<div><i>◫</i><strong>显影未完成</strong><p>灵感仍保留在输入区，可以稍后重试。</p></div>";
    elements.photonError.textContent = translateError(error.message);
  } finally {
    state.photon.loading = false;
    elements.photonProject.disabled = false;
    elements.photonSkeleton.disabled = false;
    elements.photonProject.querySelector("span").textContent = "开始显影";
  }
}

async function copyPhotonResult() {
  if (!state.photon.current?.output) return;
  try {
    await navigator.clipboard.writeText(state.photon.current.output);
    showToast("显影结果已复制。", 2200);
  } catch (_) {
    showToast("当前浏览器未允许自动复制。", 2600);
  }
}

function renderPhotonHistory() {
  elements.photonHistoryList.replaceChildren();
  if (!state.photon.creations.length) {
    elements.photonHistoryList.appendChild(makeElement("p", "", "还没有本地作品。"));
    return;
  }
  state.photon.creations.forEach((creation) => {
    const row = makeElement("article", "photon-history-item");
    const open = makeElement("button", "photon-history-open");
    open.type = "button";
    const copy = makeElement("span");
    copy.append(makeElement("strong", "", creation.title), makeElement("small", "", `${PHOTON_TRACKS[creation.track]?.label || creation.track} · ${new Date(creation.created_at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`));
    open.append(makeElement("i", "", "◫"), copy);
    open.addEventListener("click", () => renderPhotonResult(creation));
    const remove = makeElement("button", "photon-history-delete", "×");
    remove.type = "button";
    remove.setAttribute("aria-label", `删除${creation.title}`);
    remove.addEventListener("click", () => deletePhotonCreation(creation.id));
    row.append(open, remove);
    elements.photonHistoryList.appendChild(row);
  });
}

async function loadPhotonCreations() {
  if (state.photon.creationsLoaded) return renderPhotonHistory();
  let saved = [];
  try { saved = JSON.parse((await storage.get(STORAGE_KEYS.photonCreations)) || "[]"); } catch (_) {}
  state.photon.creations = Array.isArray(saved) ? saved.slice(0, 10) : [];
  state.photon.creationsLoaded = true;
  renderPhotonHistory();
}

async function savePhotonCreation() {
  const creation = state.photon.current;
  if (!creation) return;
  state.photon.creations = [creation, ...state.photon.creations.filter((item) => item.id !== creation.id)].slice(0, 10);
  await storage.set(STORAGE_KEYS.photonCreations, JSON.stringify(state.photon.creations));
  renderPhotonHistory();
  showToast("作品已保存到当前设备。", 2400);
}

async function deletePhotonCreation(id) {
  state.photon.creations = state.photon.creations.filter((item) => item.id !== id);
  await storage.set(STORAGE_KEYS.photonCreations, JSON.stringify(state.photon.creations));
  renderPhotonHistory();
}

async function openPhotonProjection() {
  updateProductSwitchers("photon");
  closePanels();
  elements.photonError.textContent = "";
  if (!elements.photonDialog.open) {
    elements.photonDialog.showModal();
    playSceneEntry(elements.photonDialog);
    window.requestAnimationFrame(() => { elements.photonDialog.querySelector(".photon-projection-shell").scrollTop = 0; });
  }
  await loadPhotonCreations();
  if (photonSourceMode() === "world") await updatePhotonSourceMode();
}

async function launchProduct(product) {
  product = normalizeProductId(product);
  if (!product) return;
  if (!productLaunchReady) {
    queuedProductLaunch = product;
    return;
  }
  if (!state.token) {
    const productName = productDisplayName(product);
    setAuthMode(state.authMode);
    document.querySelector(".auth-card")?.scrollIntoView({ behavior: "smooth", block: "center" });
    showToast(`请先登录冰焰，再从世界地图进入「${productName}」。`, 4200);
    return;
  }
  state.activeProduct = product;
  updateProductSwitchers(product);
  await storage.set(STORAGE_KEYS.activeProduct, product);
  closeOpenProductDialogs(product);
  if (elements.worldMapDialog.open) elements.worldMapDialog.close();
  if (product === "resonance") {
    return openConcept(elements.resonanceDialog);
  }
  if (product === "trace") {
    return openConcept(elements.traceDialog);
  }
  if (product === "oblivion") {
    return openOblivionArchive();
  }
  if (WORKSPACE_ORDER.includes(product)) {
    if (product !== state.workspace) await changeWorkspace(product);
    else playWorkspaceEntry(product);
    return;
  }
  if (product === "recruitment") await openRecruitment();
  if (product === "forge") await openStudio();
  if (product === "music") await openMusicDimension();
  if (product === "photon") await openPhotonProjection();
  if (product === "leap") await productDomains?.openLeap();
  if (product === "pulse") await productDomains?.openPulse();
}

async function createSpace(event) {
  event.preventDefault();
  elements.spaceFormError.textContent = "";
  if (!elements.spaceForm.reportValidity()) return;
  const template = selectedSpaceTemplate();
  if (!template) return;
  elements.spaceCreate.disabled = true;
  elements.spaceCreate.querySelector("span").textContent = "正在创建…";
  try {
    const created = await api("/spaces", {
      method: "POST",
      body: JSON.stringify({
        name: elements.spaceName.value.trim(),
        description: elements.spaceDescription.value.trim(),
        template_id: template.id,
        system_prompt: elements.spaceRules.value.trim(),
        icon: template.icon,
        theme: template.theme,
        monthly_token_budget: Number(elements.spaceBudget.value),
      }),
    });
    elements.spaceName.value = "";
    elements.spaceDescription.value = "";
    elements.spaceRules.value = template.system_prompt;
    await refreshStudio();
    selectSpace(created.id);
    showToast("世界已创造，现在可以预检第一项演化。", 5000);
    await haptic();
  } catch (error) {
    elements.spaceFormError.textContent = translateError(error.message);
  } finally {
    elements.spaceCreate.disabled = false;
    elements.spaceCreate.querySelector("span").textContent = "创造";
  }
}

function activeRunnerMode() {
  return document.querySelector('input[name="runner-mode"]:checked')?.value || "lean";
}

function updateRunnerModeCopy() {
  const mode = activeRunnerMode();
  const labels = { local: "零 Token 整理", lean: "执行节能演化", deep: "执行深度重算" };
  elements.runnerSend.querySelector("span").textContent = labels[mode] || labels.lean;
  scheduleSpacePreflight();
}

function resetSpacePreflight(message = "输入任务后自动预检") {
  elements.runnerRoute.textContent = message;
  elements.runnerEstimatedInput.textContent = "—";
  elements.runnerOutputCeiling.textContent = "—";
  elements.runnerCallCount.textContent = "—";
  elements.runnerCacheState.textContent = "—";
  elements.runnerImpact.textContent = "预检由应用服务器计算，不调用 OpenAI。";
}

async function previewActiveSpace() {
  const message = elements.runnerInput.value.trim();
  if (!state.activeSpaceId || !message) {
    resetSpacePreflight();
    return;
  }
  const mode = activeRunnerMode();
  elements.runnerRoute.textContent = "正在计算，不调用模型…";
  try {
    const preview = await api(`/spaces/${encodeURIComponent(state.activeSpaceId)}/preflight`, {
      method: "POST",
      body: JSON.stringify({ message, mode }),
    });
    const route = preview.execution_path || preview.path || preview.route || (mode === "local" ? "local" : "ai");
  const routeLabels = { local: "零 Token · 规则整理", cache: "缓存命中 · 直接复用", lean: "节能演化 · 单次模型调用", deep: "深度重算 · 单次模型调用", ai: "模型执行" };
    const inputEstimate = preview.estimated_input_tokens ?? preview.estimated_input ?? preview.input_tokens ?? 0;
    const outputCeiling = preview.max_output_tokens ?? preview.output_ceiling ?? 0;
    const cacheHit = Boolean(preview.cache_hit || route === "cache");
    const modelCalls = preview.model_calls ?? ((mode === "local" || cacheHit) ? 0 : 1);
    elements.runnerRoute.textContent = routeLabels[route] || route;
    elements.runnerEstimatedInput.textContent = `${Number(inputEstimate).toLocaleString()} T`;
    elements.runnerOutputCeiling.textContent = `${Number(outputCeiling).toLocaleString()} T`;
    elements.runnerCallCount.textContent = `${modelCalls} 次`;
    elements.runnerCacheState.textContent = cacheHit ? "已命中 · 0 T" : "未命中";
    elements.runnerImpact.textContent = preview.explanation || preview.impact || preview.message || "预算已在调用前核对；只有点击执行才可能调用模型。";
  } catch (error) {
    elements.runnerRoute.textContent = "预检失败";
    elements.runnerImpact.textContent = translateError(error.message);
  }
}

function scheduleSpacePreflight() {
  window.clearTimeout(state.spacePreflightTimer);
  state.spacePreflightTimer = window.setTimeout(previewActiveSpace, 260);
}

function renderSpaceHistory(runs = []) {
  elements.runnerHistory.replaceChildren();
  if (!runs.length) {
    elements.runnerHistory.appendChild(makeElement("small", "", "还没有成果记录；第一次执行后会在这里保留路径与用量。"));
    return;
  }
  runs.slice(0, 8).forEach((run) => {
    const item = document.createElement("article");
    item.className = "space-history-item";
    const path = run.execution_path || run.path || run.mode || "run";
    const message = run.message || run.input || run.task || "成果更新";
    const createdAt = run.created_at ? new Date(run.created_at).toLocaleString("zh-CN", { hour12: false }) : "";
    const total = run.total_tokens ?? run.usage?.total_tokens ?? 0;
    item.append(
      makeElement("span", "", path),
      (() => { const copy = document.createElement("div"); copy.append(makeElement("strong", "", message), makeElement("small", "", createdAt)); return copy; })(),
      makeElement("b", "", `${Number(total).toLocaleString()} T`),
    );
    elements.runnerHistory.appendChild(item);
  });
}

async function loadSpaceHistory() {
  if (!state.activeSpaceId) return;
  try {
    const data = await api(`/spaces/${encodeURIComponent(state.activeSpaceId)}/runs`);
    renderSpaceHistory(data.runs || data || []);
  } catch (_) {
      renderSpaceHistory([]);
  }
}

async function runActiveSpace() {
  const message = elements.runnerInput.value.trim();
  if (!state.activeSpaceId || !message || state.studioRunning) return;
  const spaceId = state.activeSpaceId;
  state.studioRunning = true;
  const mode = activeRunnerMode();
  elements.runnerSend.disabled = true;
  elements.runnerSend.querySelector("span").textContent = mode === "local" ? "正在规则整理…" : "正在执行…";
  elements.runnerOutput.textContent = mode === "local" ? "正在零 Token 整理这个世界…" : "正在按飞行计划演化；已先通过保守预算门槛…";
  try {
    const result = await api(`/spaces/${encodeURIComponent(spaceId)}/run`, {
      method: "POST",
      timeoutMs: 90000,
      body: JSON.stringify({ message, mode }),
    });
    const resultCopy = result.reply || result.output || (result.artifact ? `\`\`\`json\n${JSON.stringify(result.artifact, null, 2)}\n\`\`\`` : "没有返回成果内容。");
    elements.runnerOutput.innerHTML = safeMarkdown(resultCopy);
    const usage = result.usage || {};
    const path = result.execution_path || result.path || (result.cache_hit ? "cache" : mode);
    const footer = makeElement("div", "runner-usage-footer");
    const total = usage.total_tokens || 0;
    footer.append(
      makeElement("span", total === 0 ? "zero-token" : "", `本次实际 ${total.toLocaleString()} Tokens`),
      makeElement("span", "", `路径 ${path}`),
      makeElement("span", "", `输入 ${usage.input_tokens || 0} · 输出 ${usage.output_tokens || 0}`),
    );
    const saved = result.avoided_tokens ?? result.saved_tokens ?? 0;
    if (result.cache_hit && saved > 0) {
      footer.appendChild(makeElement("span", "zero-token", `复用成果，避免实际 ${Number(saved).toLocaleString()} Tokens`));
    } else if (mode === "local" && (result.estimated_tokens_saved || 0) > 0) {
      footer.appendChild(makeElement("span", "zero-token", `相对节能上限估算最多 ${Number(result.estimated_tokens_saved).toLocaleString()} Tokens`));
    }
    elements.runnerOutput.appendChild(footer);
    elements.runnerInput.value = "";
    if (result.billing) state.billing = result.billing;
    await refreshStudio();
    selectSpace(spaceId, true);
    await loadSpaceHistory();
    resetSpacePreflight("成果已更新，输入下一项变化");
    await haptic();
  } catch (error) {
    elements.runnerOutput.textContent = `运行失败：${translateError(error.message)}`;
  } finally {
    state.studioRunning = false;
    elements.runnerSend.disabled = false;
    updateRunnerModeCopy();
  }
}

function explainBillingSetup() {
  const message = state.billing?.apple_store?.message
    || "App Store Connect 商品和服务器验签尚未配置。";
  showToast(`Pro 订阅尚未启用：${message}`, 7000);
}

function splitRecruitmentValues(value) {
  return value.split(/[，,、]/).map((item) => item.trim()).filter(Boolean).slice(0, 12);
}

function setRecruitmentStatus(message) {
  if (elements.recruitmentStatus) elements.recruitmentStatus.textContent = message;
}

function futureRadarOpportunityReadHint() {
  return `首次读取或扫描更新后可能较慢，本次最多等待 ${Math.ceil(FUTURE_RADAR_OPPORTUNITY_READ_TIMEOUT_MS / 1000)} 秒。`;
}

function renderFutureRadarOpportunityStatus() {
  const radar = state.futureRadar;
  const count = (value) => Math.max(0, Number(value) || 0).toLocaleString("zh-CN");
  if (futureRadarSelectionIsPending()) {
    setRecruitmentStatus(`正在读取${futureRadarTierLabel()}的全池筛选结果… 数量将随最新结果一起更新。${futureRadarOpportunityReadHint()}`);
  } else if (radar.jobsLoading) {
    setRecruitmentStatus(radar.jobsLoaded
      ? `正在刷新主机会池；上次成功读取 ${count(radar.totalJobs)} 个机会。${futureRadarOpportunityReadHint()}`
      : `正在读取主机会池（含聊天 / 搜索待核验线索）… ${futureRadarOpportunityReadHint()}`);
  } else if (radar.jobsError) {
    setRecruitmentStatus(radar.jobsError);
  } else if (!radar.jobsLoaded) {
    setRecruitmentStatus("主机会池尚未读取；待核验线索与官网确认机会在同一池展示。");
  } else {
    const counts = radar.opportunityStats?.verification_status || {};
    setRecruitmentStatus(`主机会池 · 当前筛选 ${count(radar.totalJobs)} 个机会${radar.totalCompanies == null ? "" : ` · ${count(radar.totalCompanies)} 个企业分组`} · ChatGPT 已筛选 ${count(counts.source_screened)} · 官网已确认 ${count(counts.verified)} · 待核验 ${count(counts.pending)} · 信息有差异 ${count(counts.conflicted)}`);
  }
}

function valueAtPaths(source, paths) {
  for (const path of paths) {
    const value = path.split(".").reduce((current, key) => current?.[key], source);
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return null;
}

function syncCount(source, paths, sources, sourcePaths) {
  const directValue = valueAtPaths(source, paths);
  const direct = Number(directValue);
  if (directValue !== null && Number.isFinite(direct) && direct >= 0) return direct;
  let found = false;
  const total = (sources || []).reduce((sum, item) => {
    const rawValue = valueAtPaths(item, sourcePaths);
    const value = Number(rawValue);
    if (rawValue === null || !Number.isFinite(value) || value < 0) return sum;
    found = true;
    return sum + value;
  }, 0);
  return found ? total : null;
}

function formatSyncTime(value, fallback = "等待首次同步") {
  if (!value) return fallback;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value);
  return new Intl.DateTimeFormat("zh-CN", {
    year: parsed.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(parsed);
}

function chatgptSyncFromJobs(data) {
  return data?.data_status?.chatgpt_sync
    || data?.chatgpt_sync
    || data?.data_status?.sync?.chatgpt
    || null;
}

function ensureRecruitmentSyncPanel() {
  const existing = $("recruitment-chatgpt-sync");
  if (existing) return existing;

  const panel = document.createElement("section");
  panel.id = "recruitment-chatgpt-sync";
  panel.className = "recruitment-sync-panel";
  panel.setAttribute("role", "status");
  panel.setAttribute("aria-live", "polite");

  const header = makeElement("div", "recruitment-sync-header");
  const identity = makeElement("div", "recruitment-sync-identity");
  const orbit = makeElement("span", "recruitment-sync-orbit");
  orbit.setAttribute("aria-hidden", "true");
  orbit.append(...Array.from({ length: CHATGPT_MONITOR_SOURCE_COUNT }, (_, index) => {
    const node = makeElement("i", "unknown");
    node.style.setProperty("--orbit-angle", `${index * 360 / CHATGPT_MONITOR_SOURCE_COUNT}deg`);
    return node;
  }));
  const title = document.createElement("div");
  const eyebrow = makeElement("small", "", "CONTROLLED CHAT BRIDGE");
  const heading = makeElement("strong", "", `${CHATGPT_MONITOR_SOURCE_COUNT} 个 ChatGPT 监控源`);
  heading.dataset.syncTitle = "true";
  title.append(eyebrow, heading);
  identity.append(orbit, title);
  const badge = makeElement("button", "recruitment-sync-badge pending", "等待同步 · 查看");
  badge.type = "button";
  badge.title = "查看各监控来源的同步状态";
  badge.addEventListener("click", () => showFutureRadarBridgeDetails("overview"));
  badge.dataset.syncBadge = "true";
  header.append(identity, badge);

  const description = makeElement(
    "p",
    "recruitment-sync-description",
    "ChatGPT 对话由本机定时同步桥读取，不是点击扫描按钮直接读取；只提交结构化招聘信息。数字是各来源当前保留的信号记录，不是去重后的岗位数。",
  );
  const metrics = makeElement("div", "recruitment-sync-metrics");
  [
    ["最后同步", "last-sync", "等待首次同步"],
    ["ChatGPT 已筛选", "source_screened", "—"],
    ["已核验信号", "accepted", "—"],
    ["尚未入池信号", "pending", "—"],
    ["未通过核验信号", "rejected", "—"],
  ].forEach(([label, key, value]) => {
    const metric = document.createElement("button");
    metric.type = "button";
    metric.title = key === "last-sync" ? "查看最近同步与来源明细" : `查看${label}的具体记录`;
    metric.dataset.syncMetric = key;
    metric.append(makeElement("small", "", `${label} ↗`), makeElement("strong", "", value));
    metric.addEventListener("click", () => showFutureRadarBridgeDetails(key === "last-sync" ? "overview" : key));
    metrics.appendChild(metric);
  });
  const footer = makeElement("footer", "recruitment-sync-footer");
  footer.append(
    makeElement("span", "", "ChatGPT 已筛选的机会直接入池；官网核验是独立信息，过期或确认关闭的机会退出当前列表。"),
    makeElement("b", "", "状态待后端回报"),
  );
  panel.append(header, description, metrics, footer);

  const disclaimer = document.querySelector(".recruitment-results .recruitment-disclaimer");
  if (disclaimer?.parentNode) disclaimer.parentNode.insertBefore(panel, disclaimer);
  return panel;
}

function renderRecruitmentSyncStatus(rawStatus) {
  const panel = ensureRecruitmentSyncPanel();
  const status = rawStatus && typeof rawStatus === "object" ? rawStatus : null;
  const sources = Array.isArray(status?.sources) ? status.sources : [];
  const expectedRaw = Number(valueAtPaths(status, ["expected_source_count", "expected_sources", "configured_source_count"]));
  const expected = Number.isFinite(expectedRaw) && expectedRaw > 0 ? expectedRaw : CHATGPT_MONITOR_SOURCE_COUNT;
  const connectedValue = valueAtPaths(status, ["connected_source_count", "active_source_count", "source_count"]);
  const connected = connectedValue !== null && Number.isFinite(Number(connectedValue)) && Number(connectedValue) >= 0
    ? Number(connectedValue)
    : (sources.length || null);
  const lastSyncedAt = valueAtPaths(status, [
    "last_synced_at", "last_sync_at", "last_completed_at", "completed_at", "updated_at",
  ]);
  const latestAccepted = syncCount(status, [
    "latest_verification_counts.accepted", "accepted", "verified", "accepted_count",
    "verified_count", "counts.accepted", "counts.verified",
  ], [], []);
  const latestPending = syncCount(status, [
    "latest_verification_counts.pending", "pending", "pending_count", "pending_verification",
    "pending_verification_count", "counts.pending",
  ], [], []);
  const latestRejected = syncCount(status, [
    "latest_verification_counts.rejected", "rejected", "rejected_count", "counts.rejected",
  ], [], []);
  const sourceAccepted = syncCount(null, [], sources, ["accepted", "verified", "accepted_count", "verified_count"]);
  const sourcePending = syncCount(null, [], sources, ["pending", "pending_count", "pending_verification"]);
  const sourceRejected = syncCount(null, [], sources, ["rejected", "rejected_count"]);
  const inventoryScreened = syncCount(status, ["inventory_source_screened", "source_screened", "counts.source_screened"], [], [])
    ?? syncCount(null, [], sources, ["source_screened", "source_screened_count"]);
  const inventoryAccepted = syncCount(status, ["inventory_accepted", "counts.inventory_accepted"], [], [])
    ?? latestAccepted
    ?? sourceAccepted;
  const inventoryPending = syncCount(status, ["inventory_pending", "counts.inventory_pending"], [], [])
    ?? latestPending
    ?? sourcePending;
  const inventoryRejected = syncCount(status, ["inventory_rejected", "counts.inventory_rejected"], [], [])
    ?? latestRejected
    ?? sourceRejected;
  const rawState = String(valueAtPaths(status, [
    "transport_state", "status", "state", "bridge_status",
  ]) || "").toLowerCase();
  const verificationState = String(valueAtPaths(status, ["verification_state"]) || "").toLowerCase();
  const isRunning = /running|syncing|in_progress/.test(rawState);
  const isError = /error|failed|unavailable/.test(rawState);
  const isDisabled = /disabled|paused|inactive/.test(rawState);
  const allSourcesConnected = connected != null && connected >= expected;
  const isSynced = rawState === "synced" && allSourcesConnected && Boolean(lastSyncedAt);
  const isPartial = rawState === "partial"
    || (connected != null && connected > 0 && !isSynced);
  const visualState = isRunning
    ? "running"
    : isError
      ? "error"
      : isDisabled
        ? "disabled"
        : isSynced
          ? "synced"
          : isPartial
            ? "partial"
            : "pending";
  const badgeCopy = {
    running: "正在同步",
    error: "同步异常",
    disabled: "桥接暂停",
    synced: "同步完成",
    partial: "部分同步",
    pending: "等待同步",
  }[visualState];
  const resolvedBadgeCopy = visualState === "synced" && verificationState === "pending"
    ? "回传完成 · 部分未入池"
    : visualState === "synced" && verificationState === "complete_with_rejections"
      ? "同步完成 · 含未通过信号"
      : badgeCopy;

  panel.dataset.state = visualState;
  panel.querySelector("[data-sync-title]").textContent = `${expected} 个 ChatGPT 监控源`;
  const badge = panel.querySelector("[data-sync-badge]");
  badge.className = `recruitment-sync-badge ${visualState}`;
  badge.textContent = `${resolvedBadgeCopy} · 查看`;
  const metricValues = {
    "last-sync": formatSyncTime(lastSyncedAt),
    source_screened: inventoryScreened == null ? "—" : Number(inventoryScreened).toLocaleString("zh-CN"),
    accepted: inventoryAccepted == null ? "—" : Number(inventoryAccepted).toLocaleString("zh-CN"),
    pending: inventoryPending == null ? "—" : Number(inventoryPending).toLocaleString("zh-CN"),
    rejected: inventoryRejected == null ? "—" : Number(inventoryRejected).toLocaleString("zh-CN"),
  };
  Object.entries(metricValues).forEach(([key, value]) => {
    const target = panel.querySelector(`[data-sync-metric="${key}"] strong`);
    if (target) target.textContent = value;
  });

  const orbit = panel.querySelector(".recruitment-sync-orbit");
  if (orbit.children.length !== expected) {
    orbit.replaceChildren(...Array.from({ length: expected }, () => makeElement("i", "unknown")));
  }
  const nodes = [...orbit.children];
  nodes.forEach((node, index) => {
    node.style.setProperty("--orbit-angle", `${index * 360 / expected}deg`);
    const source = sources[index];
    const sourceState = String(source?.status || source?.state || "").toLowerCase();
    node.className = source
      ? (/error|failed|rejected/.test(sourceState)
        ? "error"
        : (!source.last_seen_at || /pending|waiting|new/.test(sourceState) ? "pending" : "active"))
      : (status && connected != null && index < connected
        ? (visualState === "error" ? "error" : visualState === "pending" ? "pending" : "active")
        : "unknown");
    node.title = source?.title || source?.name || `监控源 ${index + 1}`;
  });
  const footerStatus = panel.querySelector(".recruitment-sync-footer b");
  footerStatus.textContent = !status
    ? "状态待后端回报"
    : connected == null
      ? `${expected} 个配置目标`
      : visualState === "synced"
        ? `${expected} / ${expected} 已同步`
        : `${Math.min(connected, expected)} / ${expected} 源已回传`;
  state.recruitmentSyncStatus = status;
  if (state.futureRadar.activeTab === "bridge") bridgeDetails.refreshOverview();
  // The ChatGPT bridge can finish long before the full opportunity pool on a
  // sleeping free instance. Paint its stored NEW/UPDATED/CLOSED counters now
  // instead of leaving the dashboard blank until the slowest request ends.
  renderFutureRadarDashboard(state.futureRadar?.dashboard || {});
}

function radarCollection(payload, keys = []) {
  if (Array.isArray(payload)) return payload;
  for (const key of ["items", ...keys]) {
    if (Array.isArray(payload?.[key])) return payload[key];
  }
  return [];
}

function radarNumber(source, paths, fallback = 0) {
  const raw = valueAtPaths(source, paths);
  const value = Number(raw);
  return raw !== null && Number.isFinite(value) ? value : fallback;
}

function formatRadarTime(value, fallback = "—") {
  if (!value) return fallback;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return String(value);
  return formatSyncTime(value, fallback);
}

function radarStatusCopy(value) {
  const raw = String(value || "unknown").toLowerCase();
  return {
    open: "开放中", closed: "已关闭", reopened: "重新开放", running: "扫描中",
    success: "正常", succeeded: "正常", completed: "已完成", partial_success: "部分完成",
    partial: "部分完成", pending: "待核验", verified: "已核验", source_screened: "ChatGPT 已筛选", conflicted: "存在冲突",
    rejected: "未通过核验", invalid: "无效信号", failed: "失败", error: "异常", skipped: "已跳过", disabled: "已停用", healthy: "健康",
    discovery_limited: "发现受限", access_restricted: "访问受限", unknown: "未知",
  }[raw] || String(value || "未知");
}

function radarStatusClass(value) {
  const raw = String(value || "unknown").toLowerCase();
  if (/verified|source_screened|success|succeeded|completed|healthy|open|synced|new|discovered|reopened|official_source_found/.test(raw)) return "healthy";
  if (/running|progress|syncing|updated/.test(raw)) return "running";
  if (/error|fail|conflict|restricted|reject|invalid/.test(raw)) return "error";
  if (/partial|pending|warning|limited|skipped/.test(raw)) return "warning";
  if (/closed|disabled|paused/.test(raw)) return "muted";
  return "pending";
}

function setFutureRadarActionStatus(message, tone = "pending") {
  if (!elements.futureRadarActionStatus) return;
  elements.futureRadarActionStatus.textContent = message;
  elements.futureRadarActionStatus.className = `radar-action-status ${tone}`;
}

function futureRadarRunButton(scanType) {
  return scanType === "deep" ? elements.futureRadarDeepRun : elements.futureRadarRun;
}

function futureRadarRunLabel(scanType) {
  return scanType === "deep" ? elements.futureRadarDeepRunLabel : elements.futureRadarRunLabel;
}

function futureRadarDelayRemaining(scanType) {
  return Math.max(0, Math.ceil(((state.futureRadar.runDelayUntil[scanType] || 0) - Date.now()) / 1000));
}

function syncFutureRadarActiveRuns(dashboard = state.futureRadar.dashboard || {}) {
  state.futureRadar.activeRunTypes = new Set(futureRadarActiveRunTypes(dashboard));
  return state.futureRadar.activeRunTypes;
}

function renderFutureRadarRunAvailability(dashboard = state.futureRadar.dashboard || {}) {
  const activeRunTypes = syncFutureRadarActiveRuns(dashboard);
  FUTURE_RADAR_SCAN_TYPES.forEach((scanType) => {
    const button = futureRadarRunButton(scanType);
    const label = futureRadarRunLabel(scanType);
    if (!button || !label) return;
    const running = state.futureRadar.runStarting[scanType] || activeRunTypes.has(scanType);
    const remaining = futureRadarDelayRemaining(scanType);
    button.disabled = running || remaining > 0;
    button.toggleAttribute("aria-busy", running);
    label.textContent = running
      ? "扫描中..."
      : remaining > 0
        ? "扫描完成"
        : scanType === "deep" ? "深度扫描" : "快速扫描";
    if (remaining > 0) {
      button.title = `本次扫描已完成；${remaining} 秒后可再次扫描，避免误触。`;
    } else {
      button.title = scanType === "deep"
        ? "调用 OpenAI 搜索完整企业名录，发现新的招聘项目与官方入口；新线索进入机会池。"
        : "核对全部已知官方招聘信源（官网、ATS 与 API），更新岗位状态；默认不做 OpenAI 联网发现。";
    }
  });
}

function startFutureRadarRunDelay(scanType, seconds, message, tone = "healthy") {
  window.clearInterval(state.futureRadar.runDelayTimer[scanType]);
  const duration = Math.max(0, Math.ceil(Number(seconds) || 0));
  state.futureRadar.runDelayUntil[scanType] = Date.now() + duration * 1000;
  const tick = () => {
    const remaining = futureRadarDelayRemaining(scanType);
    if (remaining <= 0) {
      window.clearInterval(state.futureRadar.runDelayTimer[scanType]);
      state.futureRadar.runDelayTimer[scanType] = null;
      state.futureRadar.runDelayUntil[scanType] = 0;
      renderFutureRadarRunAvailability();
      setFutureRadarActionStatus(`${scanType === "deep" ? "Deep Scan" : "Quick Scan"} 已可再次启动。`, "healthy");
      return;
    }
    renderFutureRadarRunAvailability();
    setFutureRadarActionStatus(`${message} · 前端防误触 ${remaining} 秒后解除。`, tone);
  };
  tick();
  state.futureRadar.runDelayTimer[scanType] = window.setInterval(tick, 1000);
}

function futureRadarRunTone(run = {}) {
  const status = String(run.status || "success").toLowerCase();
  if (status === "failed" || status === "error") return "error";
  if (status === "partial_success" || status === "partial" || Number(run.sources_skipped || 0) > 0) return "warning";
  return "healthy";
}

function markFutureRadarRunActive(scanType) {
  const dashboard = state.futureRadar.dashboard || {};
  const activeRunTypes = new Set(futureRadarActiveRunTypes(dashboard));
  activeRunTypes.add(scanType);
  renderFutureRadarDashboard({
    ...dashboard,
    active_run_types: [...activeRunTypes],
    run_in_progress: true,
  });
}

function stopFutureRadarRunStatusPolling(scanType) {
  window.clearTimeout(state.futureRadar.runStatusPollTimer[scanType]);
  state.futureRadar.runStatusPollTimer[scanType] = null;
}

function canPollFutureRadar() {
  return Boolean(state.token && elements.recruitmentDialog?.open && !document.hidden);
}

function readFutureRadarDashboard(options) {
  return radarPollingGate.dashboard(() => api("/future-radar/dashboard", options), state.token);
}

function resumeFutureRadarRunStatusPolling() {
  if (!canPollFutureRadar() || radarPollingGate.suspended()) return;
  FUTURE_RADAR_SCAN_TYPES.forEach((scanType) => {
    if (state.futureRadar.runStatusTracking?.[scanType] || state.futureRadar.activeRunTypes.has(scanType)) {
      state.futureRadar.runStatusTracking ||= { quick: false, deep: false };
      state.futureRadar.runStatusTracking[scanType] = true;
      scheduleFutureRadarRunStatusPoll(scanType);
    }
  });
}

function scheduleFutureRadarRunStatusPoll(scanType) {
  stopFutureRadarRunStatusPolling(scanType);
  if (!canPollFutureRadar() || radarPollingGate.suspended()) return;
  state.futureRadar.runStatusPollTimer[scanType] = window.setTimeout(() => {
    state.futureRadar.runStatusPollTimer[scanType] = null;
    pollFutureRadarRunUntilTerminal(scanType);
  }, radarPollingGate.delay(FUTURE_RADAR_RUN_STATUS_POLL_MS));
}

function latestFutureRadarRunForType(scanType) {
  const matchesType = (run = {}) => {
    const runType = String(run.scan_type || run.run_type || run.trigger_type || "")
      .toLowerCase()
      .replace(/^manual_/, "");
    return runType === scanType;
  };
  return state.futureRadar.runs.find(matchesType)
    || (matchesType(state.futureRadar.dashboard?.last_scan) ? state.futureRadar.dashboard.last_scan : null);
}

async function pollFutureRadarRunUntilTerminal(scanType) {
  if (state.futureRadar.runStatusPollPending[scanType] || !canPollFutureRadar() || radarPollingGate.suspended()) return;
  const sessionToken = state.token;
  state.futureRadar.runStatusPollPending[scanType] = true;
  const scanLabel = scanType === "deep" ? "Deep Scan" : "Quick Scan";
  try {
    const dashboard = await readFutureRadarDashboard();
    if (sessionToken !== state.token || !canPollFutureRadar()) return;
    renderFutureRadarDashboard(dashboard);
    if (futureRadarActiveRunTypes(dashboard).includes(scanType)) {
      setFutureRadarLoading(true, "");
      setFutureRadarActionStatus(`${scanLabel} 仍在服务端扫描；页面会持续跟踪直到完成…`, "running");
      scheduleFutureRadarRunStatusPoll(scanType);
      return;
    }

    stopFutureRadarRunStatusPolling(scanType);
    state.futureRadar.runStatusTracking[scanType] = false;
    setFutureRadarActionStatus(`${scanLabel} 已结束，正在刷新岗位池与扫描记录…`, "running");
    // Quick and Deep finishing together share one final snapshot, not two bursts.
    if (!state.futureRadar.terminalSnapshotPromise) {
      state.futureRadar.terminalSnapshotPromise = loadFutureRadarSnapshot().finally(() => {
        state.futureRadar.terminalSnapshotPromise = null;
      });
    }
    const snapshotReadable = await state.futureRadar.terminalSnapshotPromise;
    if (sessionToken !== state.token || !canPollFutureRadar()) return;
    const terminalRun = latestFutureRadarRunForType(scanType);
    const resultCopy = !snapshotReadable
      ? `${scanLabel} 已在服务端结束；主机会池读取失败，请点击“刷新机会”重试。`
      : terminalRun
        ? `${scanLabel}：${futureRadarRunSuccessCopy(terminalRun, state.futureRadar.totalJobs)}`
        : `${scanLabel} 已在服务端结束；最新岗位池已重新读取。`;
    const tone = snapshotReadable ? futureRadarRunTone(terminalRun || {}) : "warning";
    showToast(resultCopy, 7000);
    startFutureRadarRunDelay(scanType, FUTURE_RADAR_MANUAL_DEBOUNCE_SECONDS, resultCopy, tone);
  } catch (error) {
    if (sessionToken !== state.token || !canPollFutureRadar()) {
      stopFutureRadarRunStatusPolling(scanType);
      return;
    }
    markFutureRadarRunActive(scanType);
    setFutureRadarLoading(true, "");
    setFutureRadarActionStatus(radarPollingGate.suspended()
      ? "雷达状态读取已延后，服务恢复后会自动重试；只读取服务器状态，不调用 AI，也不消耗模型 Token。"
      : `${scanLabel} 正在等待服务恢复后再次确认；不会重复启动扫描。`, "warning");
    scheduleFutureRadarRunStatusPoll(scanType);
  } finally {
    state.futureRadar.runStatusPollPending[scanType] = false;
  }
}

function startFutureRadarRunStatusPolling(scanType) {
  // A pre-POST idle response (including an in-flight read) cannot end this run.
  radarPollingGate.invalidateDashboard();
  state.futureRadar.runStatusTracking[scanType] = true;
  markFutureRadarRunActive(scanType);
  stopFutureRadarRunStatusPolling(scanType);
  pollFutureRadarRunUntilTerminal(scanType);
}

function renderFutureRadarDashboard(dashboard = state.futureRadar.dashboard) {
  if (!dashboard || !elements.futureRadarDashboard) return;
  state.futureRadar.dashboard = dashboard;
  const metrics = [
    ["NEW", "近7天新增记录", ["new", "new_jobs", "counts.new", "counts.new_jobs", "metrics.new"]],
    ["UPDATED", "更新岗位", ["updated", "updated_jobs", "counts.updated", "counts.updated_jobs", "metrics.updated"]],
    ["CLOSED", "已关闭", ["closed", "closed_jobs", "counts.closed", "counts.closed_jobs", "metrics.closed"]],
    ["PROGRAMS", "招聘项目", ["programs", "program_count", "counts.programs", "counts.recruitment_programs"]],
    ["CLOSING SOON", "即将截止", ["closing_soon", "closing_soon_jobs", "counts.closing_soon"]],
    ["DISCOVERED", "待核验及已筛选记录", ["discovered", "counts.discovered", "pending", "pending_jobs", "counts.pending", "counts.pending_verification"]],
    ["VERIFIED", "官网确认记录", ["verified", "verified_jobs", "counts.verified"]],
  ];
  elements.futureRadarDashboard.replaceChildren();
  // A lightweight dashboard read and the ChatGPT bridge remain valid even if
  // the much larger opportunity page is still loading or temporarily failed.
  // Only discard fallbacks derived from a stale opportunity page.
  const poolStats = state.futureRadar?.jobsLoaded && !state.futureRadar?.jobsError
    ? state.futureRadar.opportunityStats || {}
    : {};
  const verification = poolStats.verification_status || {};
  const latestChatSync = state.recruitmentSyncStatus?.latest_ingest_counts || {};
  const chatDiscoveredParts = [
    state.recruitmentSyncStatus?.inventory_source_screened,
    state.recruitmentSyncStatus?.inventory_pending,
    state.recruitmentSyncStatus?.inventory_conflicted,
  ];
  const chatDiscovered = chatDiscoveredParts.some((value) => value != null)
    ? chatDiscoveredParts.reduce((total, value) => total + Number(value || 0), 0)
    : null;
  const poolMetricFallbacks = {
    NEW: latestChatSync.new,
    UPDATED: latestChatSync.updated,
    CLOSED: latestChatSync.closed,
    PROGRAMS: poolStats.program_count,
    "CLOSING SOON": poolStats.closing_soon,
    DISCOVERED: poolStats.discovered_count
      ?? ([verification.pending, verification.source_screened, verification.conflicted]
        .some((value) => value != null)
        ? Number(verification.pending || 0) + Number(verification.source_screened || 0) + Number(verification.conflicted || 0)
        : chatDiscovered),
    VERIFIED: poolStats.verified_count
      ?? verification.verified
      ?? state.recruitmentSyncStatus?.inventory_accepted,
  };
  metrics.forEach(([code, label, paths]) => {
    const dashboardValue = valueAtPaths(dashboard, paths);
    const fallbackValue = poolMetricFallbacks[code];
    const metricValue = dashboardValue == null
      ? (fallbackValue == null ? null : Number(fallbackValue))
      : radarNumber(dashboard, paths);
    const clickable = true;
    const card = makeElement(clickable ? "button" : "article", `radar-metric metric-${code.toLowerCase().replaceAll(" ", "-")}`);
    if (clickable) {
      card.type = "button";
      card.title = `点击查看${label}对应的公司、岗位和公开链接`;
      card.setAttribute("aria-label", card.title);
      card.addEventListener("click", () => showFutureRadarMetric(code));
    }
    card.append(
      makeElement("small", "", code),
      makeElement("strong", "", metricValue == null ? "—" : metricValue.toLocaleString("zh-CN")),
      makeElement("span", "", label),
    );
    elements.futureRadarDashboard.appendChild(card);
  });

  const lastScan = valueAtPaths(dashboard, ["last_scan_at", "last_radar_scan", "last_scan.started_at", "last_run.started_at", "latest_run.started_at"]);
  const lastSuccess = valueAtPaths(dashboard, ["last_success_at", "last_successful_scan", "last_run.finished_at", "latest_success.finished_at"]);
  const derivedHealthy = state.futureRadar.sources.filter((source) => radarStatusClass(source.status || source.health) === "healthy").length;
  const sourceCounts = sourceHealthCounts(state.futureRadar.sources);
  const healthy = state.futureRadar.sourcesLoaded ? sourceCounts.healthy : radarNumber(dashboard, ["healthy_sources", "sources_healthy", "sources.healthy", "source_health.healthy"], derivedHealthy);
  const total = state.futureRadar.sourcesLoaded ? sourceCounts.all : radarNumber(dashboard, ["total_sources", "sources_total", "sources.total", "source_health.total"], state.futureRadar.sources.length);
  const errors = state.futureRadar.sourcesLoaded ? sourceCounts.error
    : radarNumber(dashboard, ["error_sources", "sources_with_errors", "sources.errors", "source_health.errors"], 0);
  elements.futureRadarLastScan.textContent = formatRadarTime(lastScan, "等待首次扫描");
  elements.futureRadarLastSuccess.textContent = formatRadarTime(lastSuccess, "尚无成功记录");
  elements.futureRadarSourceHealth.textContent = `${healthy.toLocaleString("zh-CN")} / ${total.toLocaleString("zh-CN")} 健康`;
  const activeRunTypes = futureRadarActiveRunTypes(dashboard);
  const running = activeRunTypes.length > 0;
  renderFutureRadarRunAvailability(dashboard);
  const liveClass = running ? "running" : errors > 0 ? "warning" : total > 0 ? "healthy" : "pending";
  const runningCopy = activeRunTypes.includes("quick") && activeRunTypes.includes("deep")
    ? "Quick / Deep 扫描中"
    : activeRunTypes.includes("deep")
      ? "Deep Scan 扫描中"
      : activeRunTypes.includes("quick")
        ? "Quick Scan 扫描中"
        : activeRunTypes.includes("scheduled")
          ? "自动雷达扫描中"
          : "雷达正在扫描";
  elements.futureRadarLiveState.className = `radar-live-state ${liveClass}`;
  elements.futureRadarLiveState.dataset.sourceFilter = errors > 0 ? "error" : "all";
  const liveCopy = running ? runningCopy : errors > 0 ? `${errors} 个信源异常` : total > 0 ? "情报链路在线" : "等待雷达状态";
  elements.futureRadarLiveState.replaceChildren(
    makeElement("i"),
    document.createTextNode(`${liveCopy} · 查看`),
  );
  elements.futureRadarLiveState.title = errors > 0
    ? `查看 ${errors} 个异常信源的名称、检查时间与错误原因`
    : "查看信源名称、最近检查时间与当前状态";
  elements.futureRadarLiveState.setAttribute("aria-label", `${liveCopy}；点击查看信源健康详情`);
}

function renderFutureRadarPipelineSummary(payload = state.futureRadar.pipelineSummary) {
  const container = elements.futureRadarPipeline;
  if (!container) return;
  state.futureRadar.pipelineSummary = payload || null;
  container.replaceChildren();
  const heading = makeElement("strong", "radar-pipeline-heading", "数据处理链路");
  container.appendChild(heading);
  const stages = Array.isArray(payload?.stages) ? payload.stages : [];
  if (!stages.length) {
    container.appendChild(makeElement("span", "radar-pipeline-unavailable", "链路摘要暂不可用；岗位池和扫描功能仍可单独使用。"));
    const retry = makeElement("button", "radar-pipeline-retry", "重试读取链路");
    retry.type = "button";
    retry.addEventListener("click", async () => {
      const requestToken = state.token;
      const requestId = state.futureRadar.snapshotRequestId;
      retry.disabled = true;
      retry.textContent = "正在读取…";
      try {
        const payload = await api("/future-radar/pipeline-summary");
        if (requestToken === state.token && requestId === state.futureRadar.snapshotRequestId) renderFutureRadarPipelineSummary(payload);
      }
      catch (error) {
        if (requestToken !== state.token || requestId !== state.futureRadar.snapshotRequestId) return;
        retry.disabled = false;
        retry.textContent = "重试读取链路";
        container.querySelector(".radar-pipeline-unavailable").textContent = `链路摘要读取失败：${translateError(error.message)}`;
      }
    });
    container.appendChild(retry);
    return;
  }
  const list = makeElement("div", "radar-pipeline-stages");
  for (const stage of stages) {
    const destinations = { ingest: "sources", extract: "jobs", validate: "bridge", prioritize: "jobs", deliver: "events" };
    const destination = destinations[stage.id];
    const card = makeElement(destination ? "button" : "article", `radar-pipeline-stage ${stage.status === "ready" ? "ready" : "pending"}`);
    if (destination) {
      card.type = "button";
      card.title = `查看${stage.label || "处理阶段"}的记录与依据`;
      card.addEventListener("click", () => {
        if (stage.id === "validate") showFutureRadarMetric("VERIFIED");
        else if (stage.id === "extract") resetFutureRadarFilters();
        else if (stage.id === "prioritize") {
          activateFutureRadarTab("jobs");
          selectRecruitmentTier("FOCUS");
        } else activateFutureRadarTab(destination);
        document.querySelector(`[data-radar-panel="${stage.id === "validate" ? "jobs" : destination}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
    card.append(
      makeElement("small", "", stage.status === "ready" ? "READY" : stage.status === "loading" ? "读取中" : "WAITING"),
      makeElement("strong", "", stage.count == null ? "—" : Number(stage.count).toLocaleString("zh-CN")),
      makeElement("span", "", stage.label || stage.id || "处理阶段"),
    );
    if (Number(stage.pending || 0) > 0) {
      card.appendChild(makeElement("em", "", `待核验 ${Number(stage.pending).toLocaleString("zh-CN")}`));
    }
    list.appendChild(card);
  }
  container.appendChild(list);
  const notes = makeElement("p", "radar-pipeline-note");
  notes.textContent = payload.loading
    ? "正在读取链路统计；点击阶段可先查看对应记录。"
    : `近期截止 ${Number(payload.closing_soon || 0).toLocaleString("zh-CN")} · 待查看推送 ${Number(payload.pending_notification_count || 0).toLocaleString("zh-CN")} · 优先级数量按个人筛选在机会池计算`;
  container.appendChild(notes);
}

function showFutureRadarBridgeDetails(filter = "overview") {
  activateFutureRadarTab("bridge");
  const loading = bridgeDetails.open(filter);
  const root = $("future-radar-bridge-details");
  let receipt = $("future-radar-integration-status");
  if (root && !receipt) {
    receipt = makeElement("p", "radar-pipeline-note", "正在读取推送连接状态…");
    receipt.id = "future-radar-integration-status";
    root.before(receipt);
  }
  if (receipt) void api("/future-radar/integrations/status").then((data) => {
    const push = data.webhook || {};
    receipt.textContent = `Webhook ${push.enabled ? "可接收签名推送" : "尚未配置"} · 已接收 ${push.events || 0} 个事件 · 重复投递 ${Math.max(0, (push.deliveries || 0) - (push.events || 0))} 次${push.last_received_at ? ` · 最近接收 ${formatRadarTime(push.last_received_at)}` : " · 尚未收到事件"}；REST 可用于同步和补拉。`;
  }).catch(() => { receipt.textContent = "暂时无法读取推送连接状态，可稍后重试。"; });
  document.querySelector('[data-radar-panel="bridge"]')?.scrollIntoView({ behavior: "smooth", block: "start" });
  return loading;
}

async function showFutureRadarCandidateReview() {
  return showFutureRadarBridgeDetails("needs_review");
}

function showFutureRadarMetric(code) {
  if (!["NEW", "UPDATED", "CLOSED", "PROGRAMS", "CLOSING SOON", "DISCOVERED", "VERIFIED"].includes(code)) return;
  if (code === "DISCOVERED") return showFutureRadarCandidateReview();
  if (code === "PROGRAMS") return activateFutureRadarTab("programs");
  const now = new Date();
  const iso = (value) => value.toISOString().slice(0, 10);
  const closingBefore = new Date(now);
  closingBefore.setDate(closingBefore.getDate() + 15);
  const updates = {
    status: code === "CLOSED" ? "closed" : DEFAULT_FUTURE_RADAR_STATUS,
    event_type: code === "NEW" ? "NEW" : code === "UPDATED" ? "UPDATED" : "",
    verification_status: code === "VERIFIED" ? "verified" : "",
    closing_after: code === "CLOSING SOON" ? iso(now) : "",
    closing_before: code === "CLOSING SOON" ? iso(closingBefore) : "",
    sort: code === "CLOSING SOON" ? "closing" : "changed",
  };
  Object.assign(state.futureRadar.filters, updates);
  if (elements.futureRadarFilterStatus) elements.futureRadarFilterStatus.value = updates.status;
  if (elements.futureRadarFilterEvent) elements.futureRadarFilterEvent.value = updates.event_type;
  if (elements.futureRadarFilterVerification) elements.futureRadarFilterVerification.value = updates.verification_status;
  if (elements.futureRadarFilterClosingAfter) elements.futureRadarFilterClosingAfter.value = updates.closing_after;
  if (elements.futureRadarFilterClosingBefore) elements.futureRadarFilterClosingBefore.value = updates.closing_before;
  if (elements.futureRadarFilterSort) elements.futureRadarFilterSort.value = updates.sort;
  state.recruitmentTierFilter = "ALL";
  activateFutureRadarTab("jobs");
  return loadFutureRadarJobPage(1, true);
}

function renderFutureRadarOpportunityOverview() {
  renderFutureRadarOpportunityStatus();
  const coverage = elements.futureRadarOpportunityCoverage;
  if (coverage) {
    const copy = futureRadarCoverageCopy(
      state.futureRadar.searchScope, state.futureRadar.searchCoverage, state.futureRadar.searchStatus,
    );
    coverage.classList.toggle("incomplete", copy.incomplete);
    coverage.replaceChildren(makeElement("strong", "", copy.scopeText), makeElement("p", "", copy.resultText));
    const failed = state.futureRadar.searchCoverage?.failed_employers || [];
    if (failed.length) {
      const details = makeElement("details");
      details.append(makeElement("summary", "", "查看未完成的企业"), makeElement("p", "", failed.join(" · ")));
      coverage.appendChild(details);
    }
  }
  const statsAreCurrent = Boolean(state.futureRadar.jobsAppliedQuery)
    && state.futureRadar.opportunityStatsQuery === state.futureRadar.jobsAppliedQuery;
  const stats = statsAreCurrent ? state.futureRadar.opportunityStats || {} : {};
  const counts = stats.verification_status || {};
  const count = (value) => Math.max(0, Number(value) || 0).toLocaleString("zh-CN");
  const exactCount = (value) => value == null || value === "" || !Number.isFinite(Number(value)) || Number(value) < 0
    ? "—" : Math.floor(Number(value)).toLocaleString("zh-CN");
  const pendingSelection = futureRadarSelectionIsPending();
  const statisticsStatus = state.futureRadar.jobsError ? "error"
    : state.futureRadar.jobsLoading || pendingSelection ? "loading"
      : state.futureRadar.jobsLoaded && statsAreCurrent ? "ready" : "unavailable";
  elements.futureRadarOpportunitySummary?.replaceChildren(
    ...(state.futureRadar.totalCompanies == null ? [] : [makeElement("article", "", `企业分组 ${count(state.futureRadar.totalCompanies)} · 机会 ${count(state.futureRadar.totalJobs)}`)]),
    makeElement("article", "", `均衡精选 ${exactCount(stats.balanced_total)} · 全部重点 ${exactCount(stats.priority_total)} · 全部记录 ${exactCount(stats.matching_total)}`),
    makeElement("article", "verified", `官网已确认 ${count(counts.verified)}`),
    makeElement("article", "verified", `ChatGPT 已筛选 ${count(counts.source_screened)}`),
    makeElement("article", "pending", `聊天 / 搜索发现 ${count(counts.pending)}`),
    makeElement("article", "conflicted", `信息有差异 ${count(counts.conflicted)}`),
  );
  if (state.futureRadar.jobsError) {
    elements.futureRadarOpportunitySummary?.replaceChildren(
      makeElement("article", "conflicted", state.futureRadar.jobsLoaded
        ? `本次读取失败；下方仅保留上次成功的${futureRadarTierLabel(state.futureRadar.jobsAppliedTier)}快照，请重试主机会池。`
        : "主机会池尚未加载，请重试"),
    );
  } else if (statisticsStatus === "loading") {
    elements.futureRadarOpportunitySummary?.replaceChildren(
      makeElement("article", "pending", `正在${pendingSelection ? "筛选" : "刷新"}${futureRadarTierLabel()}…`),
    );
  } else if (!state.futureRadar.jobsLoaded) {
    elements.futureRadarOpportunitySummary?.replaceChildren(
      makeElement("article", "pending", state.futureRadar.jobsError ? "主机会池尚未加载，请重试" : "正在读取主机会池…"),
    );
  }
  if (elements.futureRadarOpportunityCount) {
    elements.futureRadarOpportunityCount.textContent = statisticsStatus === "ready"
      ? count(state.futureRadar.totalJobs) : "—";
  }
  document.querySelectorAll(".recruitment-checks input").forEach((input) => {
    const label = input.closest("label");
    if (!label) return;
    let badge = label.querySelector(".radar-category-count");
    if (!badge) {
      badge = makeElement("small", "radar-category-count");
      label.appendChild(badge);
    }
    const display = futureRadarVisibleCategoryCount(stats, input.value, {
      view: state.futureRadar.jobsError ? state.futureRadar.jobsAppliedView : state.futureRadar.view,
      status: statisticsStatus,
    });
    badge.textContent = display.text;
    badge.title = display.title;
    badge.dataset.status = display.status;
  });
}

function createFutureRadarOpportunityDetail(job) {
  const details = makeElement("details", "job-tier-reason job-opportunity-detail");
  details.dataset.opportunityDetail = String(job.id || "");
  details.appendChild(makeElement("summary", "", "机会详情与来源"));
  const body = makeElement("div", "job-tier-reason-body");
  details.appendChild(body);
  let loaded = false;
  let loading = false;
  const load = async () => {
    if (!details.open || loaded || loading) return;
    loading = true;
    body.replaceChildren(makeElement("small", "", `正在读取完整机会信息… ${futureRadarOpportunityReadHint()}`));
    try {
      const detail = await api(`/future-radar/opportunities/${encodeURIComponent(job.id)}`, {
        timeoutMs: FUTURE_RADAR_OPPORTUNITY_READ_TIMEOUT_MS,
      });
      const origin = futureRadarOpportunitySource(detail);
      body.replaceChildren(
        makeElement("strong", "", [detail.company, detail.title].filter(Boolean).join(" · ")),
        makeElement("small", "", origin.description),
      );
      [
        ["岗位介绍", detail.description],
        ["岗位职责", detail.responsibilities],
        ["申请条件", detail.requirements],
      ].forEach(([label, text]) => {
        if (!text) return;
        body.append(makeElement("b", "", label), makeElement("p", "", Array.isArray(text) ? text.join("；") : String(text)));
      });
      body.appendChild(personalRadar.applicationControl(detail));
      const dates = futureRadarOpportunityDateCopy(detail);
      body.append(makeElement("span", "", dates.opening), makeElement("span", "", dates.closing));
      if (detail.history_job_id) body.append(createRadarJobHistory({ jobId: detail.history_job_id, api, make: makeElement }));
      const primaryUrl = futureRadarPublicOpportunityUrl(detail) || futureRadarPublicOpportunityUrl(job);
      if (primaryUrl) {
        const link = makeElement("a", "radar-official-link", recruitmentVerification(detail) === "verified"
          ? "打开招聘公告 / 申请入口 ↗" : "打开原始招聘线索 ↗");
        link.href = primaryUrl;
        link.target = "_blank";
        link.rel = "noreferrer";
        body.appendChild(link);
      }
      const sources = [...(detail.sources || []), ...(detail.discovered_by || []), ...(detail.verified_by || [])];
      const seen = new Set();
      sources.forEach((source) => {
        const name = typeof source === "string" ? source : (source.name || source.source_name || source.source_id || "公开来源");
        const url = futureRadarPublicOpportunityUrl(typeof source === "object" ? { url: source.source_url || source.url } : {});
        const key = `${name}|${url}`;
        if (seen.has(key)) return;
        seen.add(key);
        if (url) {
          const link = makeElement("a", "radar-official-link", `${name} ↗`);
          link.href = url;
          link.target = "_blank";
          link.rel = "noreferrer";
          body.appendChild(link);
        } else body.appendChild(makeElement("span", "", name));
      });
      if (!sources.length) body.appendChild(makeElement("span", "", "来源记录随下一次扫描更新。"));
      loaded = true;
    } catch (error) {
      body.replaceChildren(makeElement("p", "", `详情暂时无法读取：${translateError(error.message)}`));
      const retry = makeElement("button", "job-watch-button", "重试详情");
      retry.type = "button";
      retry.addEventListener("click", () => retryFutureRadarOpportunities(load));
      body.appendChild(retry);
    } finally {
      loading = false;
    }
  };
  details.addEventListener("toggle", load);
  return details;
}

function renderFutureRadarPrograms(programs = state.futureRadar.programs) {
  if (!elements.futureRadarPrograms) return;
  elements.futureRadarPrograms.replaceChildren();
  if (!programs.length) {
    elements.futureRadarPrograms.appendChild(makeElement("div", "empty-list", "尚未发现招聘项目。下一轮扫描会继续寻找公开项目级信号。"));
    return;
  }
  programs.forEach((program) => {
    const card = makeElement("article", "radar-entity-card program-card");
    const top = makeElement("div", "radar-entity-top");
    const verification = program.verification_status || program.verification || "pending";
    top.append(
      makeElement("span", "radar-entity-company", program.company || program.company_name || "招聘机构"),
      makeElement("span", `radar-status-badge ${radarStatusClass(verification)}`, radarStatusCopy(verification)),
    );
    const dates = [program.opening_date ? `开放 ${program.opening_date}` : null, program.closing_date ? `截止 ${program.closing_date}` : null].filter(Boolean).join(" · ") || "时间窗待确认";
    const cities = Array.isArray(program.cities) ? program.cities.join(" · ") : (program.region || program.city || "地区待确认");
    const programSources = Array.isArray(program.sources) ? program.sources : [];
    const discoverySources = programSources.filter((source) => source.verification_role === "discovery");
    const verificationSources = programSources.filter((source) => source.verification_role === "verification");
    const sourceRow = makeElement("div", "radar-provenance-row");
    sourceRow.append(
      makeElement("span", "", `发现：${sourceDisplayValue(program.discovered_by || discoverySources || program.source, "公开信号")}`),
      makeElement("span", "", `核验：${sourceDisplayValue(program.verified_by || program.verification_sources || verificationSources, "等待官方来源")}`),
    );
    card.append(
      top,
      makeElement("h4", "", program.program_name || program.name || "招聘项目"),
      makeElement("p", "radar-entity-meta", `${radarStatusCopy(program.status || "unknown")} · ${dates}`),
      makeElement("p", "radar-entity-meta", `${radarNumber(program, ["job_count", "jobs_count", "counts.jobs"], 0)} 个岗位 · ${cities}`),
      sourceRow,
    );
    const linkValue = program.official_url || program.url || program.application_url;
    if (/^https:\/\//.test(linkValue || "")) {
      const link = makeElement("a", "radar-official-link", "打开官方招聘项目 ↗");
      link.href = linkValue;
      link.target = "_blank";
      link.rel = "noreferrer";
      card.appendChild(link);
    }
    elements.futureRadarPrograms.appendChild(card);
  });
}

function eventIdentity(event) {
  return String(event.id ?? event.event_id ?? `${event.event_type || "event"}:${event.detected_at || event.created_at || ""}:${event.external_id || event.entity_id || ""}`);
}

function eventTimestamp(event) {
  return event.detected_at || event.created_at || event.updated_at || event.occurred_at;
}

function renderFutureRadarEvents(events = state.futureRadar.events) {
  if (!elements.futureRadarEvents) return;
  elements.futureRadarEvents.replaceChildren();
  if (!events.length) {
    elements.futureRadarEvents.appendChild(makeElement("div", "empty-list", "情报流正在监听新项目、岗位变化与核验结果。"));
    return;
  }
  events.forEach((event) => {
    const type = String(event.event_type || event.type || "SIGNAL").toUpperCase();
    const card = makeElement("article", `radar-event event-${type.toLowerCase().replaceAll("_", "-")}`);
    const rail = makeElement("span", "radar-event-rail");
    const body = makeElement("div", "radar-event-body");
    const heading = makeElement("div", "radar-event-heading");
    heading.append(
      makeElement("span", `radar-event-type ${radarStatusClass(type)}`, type.replaceAll("_", " ")),
      makeElement("time", "", formatRadarTime(eventTimestamp(event), "时间待确认")),
    );
    const before = event.before_data || event.before;
    const after = event.after_data || event.after;
    const entityRecord = after || before || {};
    const entityTitle = [entityRecord.company, entityRecord.title || entityRecord.program_name].filter(Boolean).join(" · ");
    const entity = event.company || event.entity_name || event.title || event.program_name || entityTitle || event.external_id || "招聘情报更新";
    body.append(heading, makeElement("strong", "", entity));
    const summary = event.summary || event.message || event.description;
    if (summary) body.appendChild(makeElement("p", "", summary));
    const sourceUrl = futureRadarPublicOpportunityUrl(entityRecord) || futureRadarPublicOpportunityUrl(event);
    if (sourceUrl) {
      const sourceLink = makeElement("a", "radar-official-link", "打开公开招聘来源 ↗");
      sourceLink.href = sourceUrl;
      sourceLink.target = "_blank";
      sourceLink.rel = "noreferrer";
      body.appendChild(sourceLink);
    }
    const changedFields = Array.isArray(event.changed_fields)
      ? event.changed_fields
      : (before && after ? [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key])) : []);
    if (changedFields.length) {
      const changes = makeElement("details", "radar-event-diff");
      changes.appendChild(makeElement("summary", "", `查看 ${changedFields.length} 项变化`));
      const list = makeElement("div", "radar-event-diff-list");
      changedFields.slice(0, 8).forEach((field) => {
        const row = makeElement("p");
        row.append(
          makeElement("b", "", field),
          makeElement("del", "", before?.[field] ?? "—"),
          makeElement("i", "", "→"),
          makeElement("ins", "", after?.[field] ?? "—"),
        );
        list.appendChild(row);
      });
      changes.appendChild(list);
      body.appendChild(changes);
    }
    card.append(rail, body);
    elements.futureRadarEvents.appendChild(card);
  });
}

function renderFutureRadarSources(sources = state.futureRadar.sources) {
  if (!elements.futureRadarSources) return;
  elements.futureRadarSources.replaceChildren();
  const counts = sourceHealthCounts(sources);
  const toolbar = makeElement("div", "radar-source-controls");
  toolbar.setAttribute("aria-label", "按信源状态筛选");
  for (const [filter, label] of [["all", "全部信源"], ["error", "仅异常"], ["limited", "受限"], ["partial", "部分完成"], ["healthy", "健康"], ["pending", "待核验"]]) {
    const button = makeElement("button", "radar-source-filter", `${label} ${counts[filter]}`);
    button.type = "button";
    button.setAttribute("aria-pressed", String(state.futureRadar.sourceHealthFilter === filter));
    button.addEventListener("click", () => {
      state.futureRadar.sourceHealthFilter = filter;
      renderFutureRadarSources();
    });
    toolbar.appendChild(button);
  }
  const refresh = makeElement("button", "radar-source-filter", "刷新信源状态");
  refresh.type = "button";
  refresh.addEventListener("click", async () => {
    refresh.disabled = true;
    try { await refreshFutureRadarSources(); }
    catch { showToast("信源状态暂时无法读取，请稍后重试。"); }
    finally { refresh.disabled = false; }
  });
  toolbar.appendChild(refresh);
  elements.futureRadarSources.appendChild(toolbar);
  if (state.futureRadar.sourceRetryFeedback) elements.futureRadarSources.appendChild(makeElement("p", "radar-entity-meta", state.futureRadar.sourceRetryFeedback));
  elements.futureRadarSources.appendChild(makeElement("p", "radar-entity-meta", "健康＝最近读取成功；异常＝最近读取失败；受限＝读取渠道受限；部分完成＝只读取了部分页面；待核验＝尚未确认。"));
  elements.futureRadarSources.appendChild(makeElement("p", "radar-entity-meta", "这里检查招聘信息读取渠道。公众号不单列；导入的公众号文章保留在对应招聘信息的来源中。"));
  if (!sources.length) {
    elements.futureRadarSources.appendChild(makeElement("div", "empty-list", "Source Registry 尚未返回可展示的信源。"));
    return;
  }
  const visibleSources = filterSourcesByHealth(sources, state.futureRadar.sourceHealthFilter);
  if (!visibleSources.length) elements.futureRadarSources.appendChild(makeElement("div", "empty-list", "当前没有符合此状态的信源。点击“全部信源”可返回完整列表。"));
  visibleSources.forEach((source) => {
    const status = sourceHealthStatus(source);
    const group = sourceHealthGroup(source);
    const card = makeElement("article", "radar-entity-card source-card");
    const top = makeElement("div", "radar-entity-top");
    top.append(
      makeElement("span", "radar-source-type", String(source.source_type || source.platform || "public_source").replaceAll("_", " ")),
      makeElement("span", `radar-status-badge ${["limited", "partial", "pending"].includes(group) ? "warning" : group}`, radarStatusCopy(status)),
    );
    card.append(
      top,
      makeElement("h4", "", source.name || source.company || "公开信源"),
      makeElement("p", "radar-entity-meta", `优先级 ${source.priority ?? "—"} · ${source.trust_level || "UNKNOWN"} · 每 ${source.interval_minutes ?? "—"} 分钟`),
      makeElement("p", "radar-entity-meta", `最近检查 ${formatRadarTime(source.last_checked_at, "尚未检查")} · 最近成功 ${formatRadarTime(source.last_success_at, "尚无记录")}`),
    );
    if (source.latest_article_title) {
      card.appendChild(makeElement(
        "p",
        "radar-source-article",
        `最近文章：${source.latest_article_title} · ${formatRadarTime(source.latest_article_at, "时间待确认")}`,
      ));
    } else if (String(source.source_type || "") === "wechat_public") {
      card.appendChild(makeElement("p", "radar-source-article muted", "最近文章：尚无可验证的公开文章信号"));
    }
    card.appendChild(makeElement("p", "radar-entity-meta", sourceHealthExplanation(source)));
    if (sourceHealthGroup(source) === "error" && source.last_error) card.appendChild(makeElement("p", "radar-source-error", futureRadarSourceErrorCopy(source)));
    const actions = makeElement("div", "radar-source-controls");
    if (/^https:\/\//i.test(source.url || "")) {
      const link = makeElement("a", "radar-official-link", "打开信源原文 ↗");
      link.href = source.url;
      link.target = "_blank";
      link.rel = "noreferrer";
      actions.appendChild(link);
    }
    if (source.can_retry_without_ai) {
      const retry = makeElement("button", "radar-source-filter", state.futureRadar.sourceRetrying === source.id ? "正在核验…" : "重新核验（不调用 AI）");
      retry.type = "button";
      retry.disabled = Boolean(state.futureRadar.sourceRetrying);
      retry.addEventListener("click", () => retryFutureRadarSource(source));
      actions.appendChild(retry);
    }
    card.appendChild(actions);
    elements.futureRadarSources.appendChild(card);
  });
}

async function refreshFutureRadarSources() {
  resumeFutureRadarReadGates();
  const requestId = ++state.futureRadar.sourcesRequestId;
  const payload = await api("/future-radar/sources?enabled=true");
  if (requestId !== state.futureRadar.sourcesRequestId) return;
  state.futureRadar.sources = payload.items || payload.sources || [];
  state.futureRadar.sourcesLoaded = true;
  renderFutureRadarSources();
  renderFutureRadarDashboard(state.futureRadar.dashboard || {});
}

async function retryFutureRadarSource(source) {
  if (state.futureRadar.sourceRetrying) return;
  state.futureRadar.sourceRetrying = source.id;
  state.futureRadar.sourceRetryFeedback = `正在重新核验：${source.name}。`;
  renderFutureRadarSources();
  try {
    const run = await api("/future-radar/run", { method: "POST", body: JSON.stringify({scan_type: "quick", source_ids: [source.id]}), timeoutMs: 120_000 });
    state.futureRadar.sourceRetryFeedback = `${source.name}：${futureRadarRunSuccessCopy(run, state.futureRadar.totalJobs)}`;
    await refreshFutureRadarSources();
    const current = state.futureRadar.sources.find((item) => item.id === source.id);
    showToast(`${source.name}：${radarStatusCopy(sourceHealthStatus(current))}`, 6500);
  } catch (error) {
    state.futureRadar.sourceRetryFeedback = `${source.name}：${futureRadarRunErrorCopy(error, "quick")}`;
    showToast(state.futureRadar.sourceRetryFeedback, 6500);
  } finally {
    state.futureRadar.sourceRetrying = null;
    renderFutureRadarSources();
  }
}

function renderFutureRadarRuns(runs = state.futureRadar.runs) {
  if (!elements.futureRadarRuns) return;
  elements.futureRadarRuns.replaceChildren();
  if (!runs.length) {
    elements.futureRadarRuns.appendChild(makeElement("div", "empty-list", "尚无 Radar Run 记录。可以点击“快速扫描”核对已知官方信源。"));
    return;
  }
  runs.forEach((run) => {
    const status = run.status || "unknown";
    const card = makeElement("article", "radar-entity-card run-card");
    const top = makeElement("div", "radar-entity-top");
    top.append(
      makeElement("span", "radar-run-id", run.id ? `RUN ${String(run.id).slice(0, 12)}` : "RADAR RUN"),
      makeElement("span", `radar-status-badge ${radarStatusClass(status)}`, radarStatusCopy(status)),
    );
    const checked = radarNumber(run, ["sources_checked", "counts.sources_checked"], 0);
    const succeeded = radarNumber(run, ["sources_succeeded", "counts.sources_succeeded"], 0);
    card.append(
      top,
      makeElement("h4", "", formatRadarTime(run.started_at || run.created_at, "扫描时间待确认")),
      makeElement("p", "radar-entity-meta", `${succeeded} / ${checked} 个信源成功 · ${radarNumber(run, ["sources_failed", "counts.sources_failed"], 0)} 个失败`),
      makeElement("p", "radar-run-delta", `＋${radarNumber(run, ["new_jobs", "counts.new_jobs"], 0)} NEW · ↻${radarNumber(run, ["updated_jobs", "counts.updated_jobs"], 0)} UPDATED · ×${radarNumber(run, ["closed_jobs", "counts.closed_jobs"], 0)} CLOSED`),
      makeElement("p", "radar-entity-meta", `${radarNumber(run, ["articles_discovered"], 0)} 篇新文章 · ${radarNumber(run, ["ai_calls"], 0)} 次 AI · ${radarNumber(run, ["model_tokens_used"], 0).toLocaleString("zh-CN")} Tokens`),
    );
    elements.futureRadarRuns.appendChild(card);
  });
}

function activateFutureRadarTab(tab) {
  const next = ["jobs", "programs", "events", "sources", "runs", "saved", "applied", "wechat", "bridge", "graph", "timeseries"].includes(tab) ? tab : "jobs";
  state.futureRadar.activeTab = next;
  document.querySelectorAll("[data-radar-tab]").forEach((button) => {
    const active = button.dataset.radarTab === next;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll("[data-radar-panel]").forEach((panel) => {
    panel.classList.toggle("hidden", panel.dataset.radarPanel !== next);
  });
}

function resetFutureRadarGraph() {
  loadFutureRadarGraph.requestId = (loadFutureRadarGraph.requestId || 0) + 1;
  loadFutureRadarGraph.loading = false;
  futureRadarMapController?.destroy();
  futureRadarMapController = null;
  const graphHost = $("future-radar-graph-view");
  if (graphHost) {
    graphHost.replaceChildren();
    delete graphHost.selectGraphNode;
    delete graphHost.dataset.graphSnapshotStatus;
    graphHost.dataset.graphSnapshotStale = "false";
  }
  const status = $("future-radar-graph-status");
  if (status) status.textContent = "请登录后同步公开招聘地理图谱。";
  const refresh = $("future-radar-graph-refresh");
  if (refresh) refresh.disabled = false;
}

async function updateFutureRadarMap(graph, sessionToken = state.token) {
  const host = $("future-radar-map-view");
  if (!host) return;
  // Neither map code nor administrative geometry is loaded on the login/main-pool path.
  futureRadarMapLoading ||= import("./future-radar-map.js").then(async (module) => {
    await import("./future-radar-map.css");
    return module;
  }).catch((error) => {
    futureRadarMapLoading = null;
    throw error;
  });
  const { createFutureRadarMap } = await futureRadarMapLoading;
  if (sessionToken !== state.token) return;
  if (!futureRadarMapController) {
    futureRadarMapController = createFutureRadarMap({ host, onSelect: (node) => {
      $("future-radar-graph-view")?.selectGraphNode?.(node);
    } });
  }
  futureRadarMapController.update(graph);
}

async function loadFutureRadarGraph() {
  if (loadFutureRadarGraph.loading) return;
  loadFutureRadarGraph.loading = true;
  const requestId = loadFutureRadarGraph.requestId = (loadFutureRadarGraph.requestId || 0) + 1;
  const sessionToken = state.token;
  const host = $("future-radar-graph-view"); const status = $("future-radar-graph-status");
  const refresh = $("future-radar-graph-refresh");
  const hasSnapshot = Boolean(host.querySelector("svg"));
  if (refresh) refresh.disabled = true;
  // Map controls and the offline base map can appear while the bounded graph read runs.
  const mapPreparation = updateFutureRadarMap({ status: "loading" }, sessionToken).catch(() => {});
  try {
    radarPollingGate.resume({ allowImmediate: true });
    status.textContent = `正在将岗位池的公开关系同步到 Neo4j…首次连接可能需要最多 60 秒。${hasSnapshot ? "等待期间展示上次成功快照。" : ""}`;
    const graph = await api("/future-radar/graph", { timeoutMs: 60000 });
    await mapPreparation;
    if (requestId !== loadFutureRadarGraph.requestId || sessionToken !== state.token) return;
    if (graph.status !== "synced") { showGraphFailure(graph.message || `Neo4j 状态：${graph.status}`); return; }
    try { await updateFutureRadarMap(graph, sessionToken); }
    catch (_) {
      const mapHost = $("future-radar-map-view");
      if (mapHost && !futureRadarMapController) mapHost.textContent = "地图资源暂时无法加载；请再次同步重试。下方关系图仍可使用。";
    }
    if (requestId !== loadFutureRadarGraph.requestId || sessionToken !== state.token) return;
    const allNodes = graph.nodes || [];
    const locationNodes = allNodes.filter((item) => item.kind === "location");
    const linkedSkills = new Set((graph.relationships || []).filter(edge => edge.kind === "REQUIRES").map(edge => edge.target));
    const nodes = allNodes.filter(item => item.kind !== "skill" || linkedSkills.has(item.id));
    if (!nodes.length) { host.replaceChildren(); delete host.selectGraphNode; delete host.dataset.graphSnapshotStatus; host.dataset.graphSnapshotStale = "false"; status.textContent = `Neo4j 已连接，当前没有可画关系的岗位。机会池为 ${graph.postgres_opportunities_considered || 0} 条；请先正常导入岗位，再刷新图谱。`; return; }
    const groups = locationNodes.length ? ["employer", "opportunity", "skill", "location"] : ["employer", "opportunity", "skill"];
    const svgWidth = locationNodes.length ? 1320 : 1000;
    const rowHeight = 44;
    const svgHeight = Math.max(610, 84 + (Math.max(...groups.map((kind) => nodes.filter((item) => item.kind === kind).length)) - 1) * rowHeight);
    const positions = new Map();
    groups.forEach((kind, groupIndex) => {
      const items = nodes.filter((item) => item.kind === kind);
      items.forEach((item, index) => positions.set(item.id, { x: 115 + groupIndex * 300, y: 42 + index * rowHeight }));
    });
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.setAttribute("viewBox", `0 0 ${svgWidth} ${svgHeight}`); svg.setAttribute("height", String(svgHeight)); svg.style.minWidth = `${svgWidth}px`; svg.style.minHeight = `${svgHeight}px`; svg.setAttribute("role", "group"); svg.setAttribute("aria-label", "Future Radar 企业岗位技能地区关系图");
    (locationNodes.length ? ["企业", "岗位", "技能", "地区"] : ["企业", "岗位", "技能"]).forEach((label, index) => {
      const text = document.createElementNS(svg.namespaceURI, "text"); text.setAttribute("x", 115 + index * 300); text.setAttribute("y", "20"); text.setAttribute("fill", "#d9f5ff"); text.style.fontSize = "14px"; text.textContent = label; svg.append(text);
    });
    const visibleEdges = (graph.relationships || []).filter((edge) => positions.has(edge.source) && positions.has(edge.target));
    const edgeElements = [];
    const nodeElements = new Map();
    let selectedId = null;
    visibleEdges.forEach((edge) => {
      const from = positions.get(edge.source), to = positions.get(edge.target); if (!from || !to) return;
      const line = document.createElementNS(svg.namespaceURI, "line"); line.setAttribute("x1", from.x); line.setAttribute("y1", from.y); line.setAttribute("x2", to.x); line.setAttribute("y2", to.y); line.setAttribute("class", `radar-graph-edge ${edge.kind.toLowerCase()}`); svg.append(line);
      edgeElements.push({ edge, line });
    });
    nodes.forEach((item) => {
      const point = positions.get(item.id); if (!point) return;
      const group = document.createElementNS(svg.namespaceURI, "g"); group.setAttribute("class", `radar-graph-node ${item.kind}`);
      group.setAttribute("role", "button"); group.setAttribute("tabindex", "0"); group.setAttribute("aria-label", `${item.label}，查看相邻关系`); group.setAttribute("aria-pressed", "false"); group.style.cursor = "pointer";
      const title = document.createElementNS(svg.namespaceURI, "title"); title.textContent = item.label; group.append(title);
      const circle = document.createElementNS(svg.namespaceURI, "circle"); circle.setAttribute("cx", point.x); circle.setAttribute("cy", point.y); circle.setAttribute("r", item.kind === "employer" ? "12" : "8");
      group.append(circle);
      const text = document.createElementNS(svg.namespaceURI, "text"); text.setAttribute("x", point.x + 16); text.setAttribute("y", point.y + 4); text.style.fontSize = "14px"; text.textContent = item.label.length > 16 ? `${item.label.slice(0, 15)}…` : item.label; group.append(text); svg.append(group);
      nodeElements.set(item.id, { group, circle });
      group.addEventListener("click", () => selectNode(item));
      group.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectNode(item); }
      });
    });
    // Keep vertical navigation in the recruitment panel, with native horizontal
    // scrolling for the readable, full-width graph (including keyboard access).
    host.setAttribute("role", "region");
    host.setAttribute("tabindex", "0");
    host.setAttribute("aria-label", "企业岗位技能地区关系图，可左右滚动；上下滚动浏览面板");
    const navigation = document.createElement("div"); navigation.className = "radar-graph-navigation";
    const search = document.createElement("input"); search.type = "search"; search.placeholder = "搜索全部企业、岗位、技能或地区"; search.setAttribute("aria-label", "搜索完整关系图实体");
    const picker = document.createElement("select"); picker.setAttribute("aria-label", "定位完整关系图实体");
    function populateEntities() {
      picker.replaceChildren();
      const empty = document.createElement("option"); empty.value = ""; empty.textContent = "选择实体并定位相邻关系"; picker.append(empty);
      const query = search.value.trim().toLocaleLowerCase();
      const kinds = {employer: "企业", opportunity: "岗位", skill: "技能", location: "地区"};
      for (const item of nodes.filter(item => item.label.toLocaleLowerCase().includes(query))) {
        const option = document.createElement("option"); option.value = item.id; option.textContent = `${kinds[item.kind] || item.kind} · ${item.label}`; picker.append(option);
      }
    }
    search.addEventListener("input", populateEntities);
    picker.addEventListener("change", () => {
      const item = nodes.find(item => item.id === picker.value);
      selectNode(item || null, false);
      if (item) nodeElements.get(item.id)?.group.scrollIntoView?.({block: "center", inline: "nearest", behavior: "auto"});
    });
    populateEntities(); navigation.append(search, picker);
    host.replaceChildren(navigation, svg);
    // Map-originated choices already changed map filters. Only mirror the
    // graph highlight; feeding them back would erase employer/drill filters.
    host.selectGraphNode = (item) => selectNode(item, false, false);
    const storedRelationships = Number(graph.relationships_stored ?? graph.relationships_written ?? graph.relationships?.length ?? 0);
    const fullStatus = `已同步 ${graph.opportunities} 个岗位，图中显示 ${nodes.length} 个实体和 ${visibleEdges.length} 条关系；Neo4j 当前岗位范围内共 ${storedRelationships} 条关系。仅同步公开招聘信息，个人投递状态不会写入图谱。`;
    host.dataset.graphSnapshotStatus = fullStatus;
    host.dataset.graphSnapshotStale = "false";
    status.textContent = fullStatus;
    function selectNode(item, toggle = true, syncMap = true) {
      selectedId = item ? (toggle && selectedId === item.id ? null : item.id) : null;
      if (syncMap) futureRadarMapController?.selectNode(selectedId ? item : null);
      const selectedInPreview = Boolean(selectedId && nodeElements.has(selectedId));
      const adjacent = visibleEdges.filter((edge) => edge.source === selectedId || edge.target === selectedId);
      const neighbors = new Set([selectedId, ...adjacent.flatMap((edge) => [edge.source, edge.target])]);
      nodeElements.forEach(({ group, circle }, id) => {
        group.style.opacity = !selectedInPreview || neighbors.has(id) ? "1" : "0.25";
        group.setAttribute("aria-pressed", String(id === selectedId));
        circle.style.strokeWidth = id === selectedId ? "3px" : "";
        circle.style.stroke = id === selectedId ? "#ffffff" : "";
      });
      edgeElements.forEach(({ edge, line }) => {
        const highlighted = selectedInPreview && (edge.source === selectedId || edge.target === selectedId);
        line.style.opacity = !selectedInPreview || highlighted ? "1" : "0.08";
        line.style.strokeWidth = highlighted ? "3px" : "";
      });
      const snapshotStatus = host.dataset.graphSnapshotStale === "true"
        ? `${fullStatus} 当前保留上次成功快照，本次刷新未成功。`
        : loadFutureRadarGraph.loading ? `${fullStatus} 正在刷新，当前为上次成功快照。` : fullStatus;
      if (selectedId && !selectedInPreview) {
        const fullAdjacent = (graph.relationships || []).filter((edge) => edge.source === selectedId || edge.target === selectedId);
        status.textContent = `${snapshotStatus} 已选择“${item.label}”，当前缩略预览未包含该实体。${fullAdjacent.length ? `完整输入图中关联 ${fullAdjacent.length} 条关系。` : ""}`;
      } else status.textContent = selectedId ? `${snapshotStatus} 已选择“${item.label}”，图中关联 ${adjacent.length} 条关系；再次选择可复原。` : snapshotStatus;
    }
  } catch (error) {
    // A fast API failure may precede the lazy module. Paint failure only after
    // preparation, so a late map mount cannot leave a false loading state.
    await mapPreparation;
    if (requestId === loadFutureRadarGraph.requestId && sessionToken === state.token) showGraphFailure(error.message);
  }
  finally {
    if (requestId === loadFutureRadarGraph.requestId) {
      loadFutureRadarGraph.loading = false;
      if (refresh) refresh.disabled = false;
    }
  }
  function showGraphFailure(message) {
    futureRadarMapController?.update({ status: "unavailable", message });
    if (hasSnapshot) {
      host.dataset.graphSnapshotStale = "true";
      status.textContent = `${host.dataset.graphSnapshotStatus || ""} 图谱同步失败：${message}。当前保留上次成功快照，请稍后重试。`;
    } else status.textContent = `图谱同步失败：${message}`;
  }
}

async function loadFutureRadarTimeseries() {
  const host = $("future-radar-timeseries-chart"); const table = $("future-radar-timeseries-table");
  const status = $("future-radar-timeseries-status"); host.replaceChildren(); table.replaceChildren();
  status.textContent = "正在汇总近 90 天的扫描记录与机会变化…";
  try {
    const series = await api("/future-radar/timeseries?days=90");
    const points = series.points || [];
    if (!points.length) { status.textContent = "目前没有近 90 天扫描历史；完成一次正常扫描后这里会开始形成时间序列。"; return; }
    const width = 900, height = 280, left = 52, right = 20, top = 20, bottom = 38;
    const visible = points.slice(-45); const keys = ["new_events", "closed_events"];
    const max = Math.max(1, ...visible.flatMap((item) => keys.map((key) => Number(item[key] || 0))));
    const x = (index) => left + index * (width - left - right) / Math.max(1, visible.length - 1);
    const y = (value) => height - bottom - Number(value || 0) * (height - top - bottom) / max;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "未来雷达新增与关闭岗位事件时间序列");
    [0, .5, 1].forEach((ratio) => {
      const yy = top + ratio * (height - top - bottom); const line = document.createElementNS(svg.namespaceURI, "line");
      line.setAttribute("x1", left); line.setAttribute("x2", width - right); line.setAttribute("y1", yy); line.setAttribute("y2", yy); line.setAttribute("class", "radar-timeseries-grid"); svg.append(line);
      const label = document.createElementNS(svg.namespaceURI, "text"); label.setAttribute("x", left - 8); label.setAttribute("y", yy + 4); label.setAttribute("text-anchor", "end"); label.setAttribute("class", "radar-timeseries-label"); label.textContent = String(Math.round(max * (1 - ratio))); svg.append(label);
    });
    const colors = { new_events: "#69dfc4", closed_events: "#ffac82" };
    keys.forEach((key) => {
      const polyline = document.createElementNS(svg.namespaceURI, "polyline");
      polyline.setAttribute("points", visible.map((item, index) => `${x(index)},${y(item[key])}`).join(" "));
      polyline.setAttribute("fill", "none"); polyline.setAttribute("stroke", colors[key]); polyline.setAttribute("stroke-width", "3"); svg.append(polyline);
    });
    [0, Math.floor((visible.length - 1) / 2), visible.length - 1].forEach((index) => {
      const label = document.createElementNS(svg.namespaceURI, "text"); label.setAttribute("x", x(index)); label.setAttribute("y", height - 12); label.setAttribute("text-anchor", "middle"); label.setAttribute("class", "radar-timeseries-label"); label.textContent = visible[index]?.day?.slice(5) || ""; svg.append(label);
    });
    host.append(svg);
    const recent = points.slice(-7).reverse();
    recent.forEach((item) => table.append(makeElement("article", "radar-entity-card",
      `${item.day} · 新增事件 ${item.new_events} · 更新 ${item.updated_events} · 关闭 ${item.closed_events} · 扫描 ${item.runs} 轮`)));
    status.textContent = `${series.method} · ${points.length} 个有活动日期 · 曲线：青色=新增事件、橙色=关闭事件。${series.privacy || ""}`;
  } catch (error) { status.textContent = `时间序列读取失败：${error.message}`; }
}

function setFutureRadarLoading(loading, errorMessage = "") {
  state.futureRadar.loading = loading;
  elements.futureRadarLoading?.classList.toggle("hidden", !loading);
  if (elements.futureRadarError) {
    elements.futureRadarError.textContent = errorMessage;
    elements.futureRadarError.classList.toggle("hidden", !errorMessage);
  }
  renderFutureRadarOpportunityStatus();
  renderFutureRadarPagination();
}

function mergeFutureRadarEvents(incoming, payload = null) {
  const combined = new Map(state.futureRadar.events.map((event) => [eventIdentity(event), event]));
  incoming.forEach((event) => combined.set(eventIdentity(event), event));
  state.futureRadar.events = [...combined.values()]
    .sort((a, b) => Date.parse(eventTimestamp(b) || 0) - Date.parse(eventTimestamp(a) || 0))
    .slice(0, 100);
  const explicitCursor = valueAtPaths(payload, ["last_event_id", "next_after_event_id", "cursor"]);
  if (explicitCursor !== null) state.futureRadar.lastEventId = explicitCursor;
  else if (incoming.length) {
    const numericIds = incoming.map((event) => Number(event.id ?? event.event_id)).filter(Number.isFinite);
    if (numericIds.length) state.futureRadar.lastEventId = Math.max(...numericIds);
    else {
      const newest = [...incoming].sort((a, b) => Date.parse(eventTimestamp(b) || 0) - Date.parse(eventTimestamp(a) || 0))[0];
      state.futureRadar.lastEventId = newest?.id ?? newest?.event_id ?? state.futureRadar.lastEventId;
    }
  }
}

function renderFutureRadarPagination() {
  if (!elements.futureRadarPagination) return;
  const companyView = (state.futureRadar.jobsError ? state.futureRadar.jobsAppliedView : state.futureRadar.view) === "companies";
  const total = companyView ? state.futureRadar.totalCompanies : state.futureRadar.totalJobs;
  const pageSize = state.futureRadar.jobsError ? state.futureRadar.jobsAppliedPageSize || state.futureRadar.pageSize : state.futureRadar.pageSize;
  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  elements.futureRadarPageStatus.textContent = futureRadarSelectionIsPending()
    ? `正在读取${futureRadarTierLabel()}的全池结果…`
    : `第 ${state.futureRadar.jobsError ? state.futureRadar.jobsAppliedPage || 1 : state.futureRadar.page} / ${totalPages} 页 · ${state.futureRadar.jobsError ? "上次成功快照" : "当前筛选"} ${Number(total || 0).toLocaleString("zh-CN")} ${companyView ? "个企业分组" : "个机会"}${companyView ? ` · ${state.futureRadar.totalJobs.toLocaleString("zh-CN")} 个机会` : ""}`;
  elements.futureRadarPagePrev.disabled = state.futureRadar.jobsLoading || Boolean(state.futureRadar.jobsError) || state.futureRadar.page <= 1;
  elements.futureRadarPageNext.disabled = state.futureRadar.jobsLoading || Boolean(state.futureRadar.jobsError) || state.futureRadar.page >= totalPages;
  elements.futureRadarPagination.classList.toggle("hidden", total <= pageSize);
  if (elements.futureRadarOpportunityRefresh) {
    elements.futureRadarOpportunityRefresh.disabled = state.futureRadar.jobsLoading;
    elements.futureRadarOpportunityRefresh.textContent = state.futureRadar.jobsLoading ? "读取机会中…" : "刷新机会 ↻";
  }
}

function recordFutureRadarOpportunityFailure(error) {
  state.futureRadar.jobsError = futureRadarOpportunityErrorCopy(error, state.futureRadar.jobsLoaded);
  return state.futureRadar.jobsError;
}

function futureRadarQuerySelectionMode(query) {
  const params = new URLSearchParams(query);
  if (params.get("balanced_only") === "true") return "balanced";
  if (params.get("priority_only") === "true") return "priority";
  if (params.get("tier_code")) return "tier";
  return "all";
}

function futureRadarPayloadMatchesQuery(payload, query) {
  const reportedMode = String(payload?.stats?.selection_mode || "").trim().toLowerCase();
  // Older compatible servers did not identify their projection. When the
  // marker is present it is authoritative and must match the request that
  // owns these cards, totals and sidebar counts.
  return !reportedMode || reportedMode === futureRadarQuerySelectionMode(query);
}

function applyFutureRadarJobsPayload(payload, query = futureRadarJobsQuery()) {
  if (!futureRadarPayloadMatchesQuery(payload, query)) return false;
  const previousError = state.futureRadar.jobsError;
  const params = new URLSearchParams(query);
  const view = (payload.view || params.get("view")) === "companies" ? "companies" : "jobs";
  state.futureRadar.companies = view === "companies" ? radarCollection(payload, ["companies"]) : [];
  state.futureRadar.jobs = view === "jobs" ? radarCollection(payload, ["opportunities", "jobs"]) : [];
  state.futureRadar.deadlineJobs = view === "companies" ? payload.deadline_opportunities || [] : [];
  state.futureRadar.jobsLoaded = true;
  state.futureRadar.jobsError = "";
  state.futureRadar.jobsUnavailable = false;
  state.futureRadar.jobsAppliedQuery = query;
  state.futureRadar.jobsAppliedTier = params.get("balanced_only") === "true"
    ? "BALANCED" : params.get("priority_only") === "true" ? "FOCUS" : params.get("tier_code") || "ALL";
  state.futureRadar.jobsAppliedView = view;
  if (previousError && elements.futureRadarError?.textContent === previousError) {
    elements.futureRadarError.textContent = "";
    elements.futureRadarError.classList.add("hidden");
  }
  if (previousError && elements.futureRadarLiveState) {
    elements.futureRadarLiveState.className = "radar-live-state healthy";
    elements.futureRadarLiveState.replaceChildren(makeElement("i"), document.createTextNode("主机会池已恢复"));
  }
  state.futureRadar.totalJobs = radarNumber(payload, ["total_opportunities"], view === "jobs"
    ? radarNumber(payload, ["total"], state.futureRadar.jobs.length)
    : payload.stats?.total_opportunities || 0);
  state.futureRadar.totalCompanies = radarNumber(payload, ["total_companies"], payload.stats?.total_companies ?? null);
  state.futureRadar.page = radarNumber(payload, ["page"], state.futureRadar.page);
  state.futureRadar.jobsAppliedPage = state.futureRadar.page;
  state.futureRadar.pageSize = radarNumber(payload, ["page_size"], state.futureRadar.pageSize);
  state.futureRadar.jobsAppliedPageSize = state.futureRadar.pageSize;
  state.futureRadar.opportunityStats = payload.stats || {};
  state.futureRadar.opportunityStatsQuery = query;
  if (payload.opportunity_revision != null) {
    state.futureRadar.opportunityRevision = String(payload.opportunity_revision);
  }
  // The deadline card and the pool must use the same 15-day result set. Refresh
  // it immediately after the pool response arrives so a stale dashboard read
  // cannot leave a visible zero beside populated closing-soon results.
  renderFutureRadarDashboard(state.futureRadar.dashboard);
  state.futureRadar.searchScope = payload.scope || state.futureRadar.searchScope;
  state.futureRadar.searchCoverage = payload.coverage ?? state.futureRadar.searchCoverage;
  state.futureRadar.searchStatus = payload.search_status || state.futureRadar.searchStatus;
  renderFutureRadarOpportunityOverview();
  renderFutureRadarPagination();
  return true;
}

function futureRadarStableOpportunityId(job) {
  return String(job?.id || job?.external_id || "").trim();
}

function mergeFutureRadarJobList(existing, incoming, action) {
  const id = futureRadarStableOpportunityId(incoming);
  if (!id) return { items: existing, changed: false };
  const next = [...existing];
  const index = next.findIndex((job) => [job?.id, job?.external_id].map(String).includes(id));
  if (action === "DELETE") {
    if (index < 0) return { items: next, changed: false };
    next.splice(index, 1);
    return { items: next, changed: true };
  }
  if (index >= 0) {
    const merged = { ...next[index], ...incoming };
    if (JSON.stringify(merged) === JSON.stringify(next[index])) return { items: next, changed: false };
    next[index] = merged;
    return { items: next, changed: true };
  }
  next.unshift(incoming);
  return { items: next, changed: true };
}

function applyFutureRadarChangePayload(payload) {
  if (payload?.full_sync_required) return { fullSyncRequired: true, changed: false };
  const changes = radarCollection(payload, ["changes", "items"]);
  let changed = false;
  for (const change of changes) {
    const action = String(change.action || "").toUpperCase();
    const job = change.job || null;
    const isDelete = action === "DELETE";
    if (!job && !isDelete) continue;
    const target = job || { id: change.job_id, external_id: change.external_id };
    const jobsResult = mergeFutureRadarJobList(state.futureRadar.jobs || [], target, action);
    state.futureRadar.jobs = jobsResult.items;
    changed = changed || jobsResult.changed;
    const recruitmentResult = mergeFutureRadarJobList(state.recruitmentJobs || [], target, action);
    state.recruitmentJobs = recruitmentResult.items;
    changed = changed || recruitmentResult.changed;
    const deadlineResult = mergeFutureRadarJobList(state.futureRadar.deadlineJobs || [], target, action);
    state.futureRadar.deadlineJobs = deadlineResult.items;
    for (const entry of state.futureRadar.companyExpansions?.values() || []) {
      if (!entry.loaded && !entry.jobs?.length) continue;
      const result = mergeFutureRadarJobList(entry.jobs || [], target, action);
      entry.jobs = result.items;
      if (result.changed) {
        changed = true;
        if (entry.open) renderFutureRadarCompanyJobs(entry);
      }
    }
  }
  const cursor = valueAtPaths(payload, ["last_event_id", "next_after_event_id", "cursor"]);
  if (cursor !== null) {
    state.futureRadar.lastEventId = cursor;
    state.futureRadar.opportunityChangeCursor = cursor;
  }
  if (payload?.opportunity_revision != null) {
    state.futureRadar.opportunityRevision = String(payload.opportunity_revision);
  }
  if (payload?.dashboard) {
    state.futureRadar.dashboard = payload.dashboard;
    renderFutureRadarDashboard(payload.dashboard);
  }
  if (changed && state.futureRadar.jobsAppliedView === "jobs") {
    state.futureRadar.totalJobs = Math.max(state.futureRadar.totalJobs || 0, state.futureRadar.jobs.length);
    renderRecruitmentJobs(state.futureRadar.jobs);
    renderRecruitmentDeadlineAlerts(filterRecruitmentByStarfield(state.futureRadar.jobs));
    renderFutureRadarPagination();
  } else if (changed) {
    renderRecruitmentDeadlineAlerts(filterRecruitmentByStarfield(state.futureRadar.deadlineJobs || []));
  }
  return { fullSyncRequired: false, changed };
}

function futureRadarJobsQuery(page = state.futureRadar.page) {
  return buildFutureRadarJobsQuery({
    page,
    pageSize: state.futureRadar.pageSize,
    filters: { ...state.futureRadar.filters, compact: true, view: state.futureRadar.view || "", ...futureRadarTierQuery(state.recruitmentTierFilter) },
    categories: selectedRecruitmentStarfields(),
  });
}

function resetFutureRadarCompanyExpansions() {
  for (const entry of state.futureRadar.companyExpansions?.values() || []) entry.controller?.abort();
  state.futureRadar.companyExpansions = new Map();
}

function futureRadarTierLabel(tier = state.recruitmentTierFilter) {
  return tier === "BALANCED" ? "均衡精选" : tier === "FOCUS" ? "全部重点" : tier === "ALL" ? "全部记录" : tier === "UNRANKED" ? "未评分机会" : tier === "BELOW_PRIORITY" ? "次级机会" : `${tier} 机会`;
}

function futureRadarSelectionIsPending() {
  if (state.futureRadar.jobsError) return false;
  if (state.futureRadar.jobsLoading && state.futureRadar.jobsRequestQuery !== state.futureRadar.jobsAppliedQuery) return true;
  if (!state.futureRadar.jobsLoaded || !state.futureRadar.jobsAppliedQuery) return false;
  const filterSignature = (query) => {
    const params = new URLSearchParams(query);
    ["page", "page_size", "compact"].forEach((key) => params.delete(key));
    params.sort();
    return params.toString();
  };
  // A starfield may change before its coalesced profile save starts the read.
  return filterSignature(futureRadarJobsQuery()) !== filterSignature(state.futureRadar.jobsAppliedQuery);
}

function waitForFutureRadarSelection(signal, delayMs) {
  if (!delayMs || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let timer;
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    timer = setTimeout(done, delayMs);
    signal.addEventListener("abort", done, { once: true });
  });
}

function syncFutureRadarSourceFilter() {
  if (!elements.futureRadarFilterSource) return;
  const selected = state.futureRadar.filters.source_id;
  elements.futureRadarFilterSource.replaceChildren(new Option("全部信源", ""));
  state.futureRadar.sources.forEach((source) => {
    elements.futureRadarFilterSource.appendChild(new Option(source.name || source.id, source.id));
  });
  elements.futureRadarFilterSource.value = selected;
}

function syncFutureRadarProgramFilter() {
  if (!elements.futureRadarFilterProgram) return;
  const selected = state.futureRadar.filters.program_id;
  elements.futureRadarFilterProgram.replaceChildren(new Option("全部项目", ""));
  state.futureRadar.programs.forEach((program) => {
    const label = [program.company, program.program_name].filter(Boolean).join(" · ") || program.id;
    elements.futureRadarFilterProgram.appendChild(new Option(label, program.id));
  });
  elements.futureRadarFilterProgram.value = selected;
}

function readFutureRadarFilters() {
  state.futureRadar.filters = {
    q: elements.futureRadarFilterQuery.value.trim(),
    company: elements.futureRadarFilterCompany.value.trim(),
    city: elements.futureRadarFilterCity.value.trim(),
    industry: elements.futureRadarFilterIndustry.value.trim(),
    employer_type: elements.futureRadarFilterEmployerType.value.trim(),
    program_id: elements.futureRadarFilterProgram.value,
    status: elements.futureRadarFilterStatus.value,
    application_status: elements.futureRadarFilterApplication?.value || "",
    verification_status: elements.futureRadarFilterVerification.value,
    source_id: elements.futureRadarFilterSource.value,
    event_type: elements.futureRadarFilterEvent.value,
    sort: elements.futureRadarFilterSort.value,
    opening_after: elements.futureRadarFilterOpeningAfter.value,
    opening_before: elements.futureRadarFilterOpeningBefore.value,
    closing_after: elements.futureRadarFilterClosingAfter.value,
    closing_before: elements.futureRadarFilterClosingBefore.value,
  };
}

function resetFutureRadarFilters() {
  elements.futureRadarFilterForm.reset();
  state.futureRadar.filters = { q: "", company: "", city: "", industry: "", employer_type: "", program_id: "", status: DEFAULT_FUTURE_RADAR_STATUS, application_status: "", verification_status: "", source_id: "", event_type: "", sort: "changed", opening_after: "", opening_before: "", closing_after: "", closing_before: "" };
  state.recruitmentTierFilter = "ALL";
  document.querySelectorAll(".recruitment-checks input").forEach(input => { input.checked = false; });
  activateFutureRadarTab("jobs");
  state.futureRadar.page = 1;
  loadFutureRadarJobPage(1, true);
}

function resumeFutureRadarReadGates() {
  // The visible recovery action represents the whole Future Radar surface.
  // Metadata and opportunities have independent budgets so a slow dashboard
  // cannot suppress the pool, but a manual retry must release both budgets.
  radarPollingGate.resume({ allowImmediate: true });
  radarOpportunityPollingGate.resume({ allowImmediate: true });
}

function retryFutureRadarOpportunities(read = null) {
  resumeFutureRadarReadGates();
  if (read) return read();
  if (state.futureRadar.manualRecoveryPromise) return state.futureRadar.manualRecoveryPromise;
  // Keep the visible pool recovery focused on the one failed read. Retrying
  // all dashboard endpoints at once can amplify database pressure precisely
  // while the service is recovering from a slow query or a rate limit.
  const recovery = loadFutureRadarJobPage(state.futureRadar.page, true, { scroll: false }).finally(() => {
    if (state.futureRadar.manualRecoveryPromise === recovery) {
      state.futureRadar.manualRecoveryPromise = null;
    }
  });
  state.futureRadar.manualRecoveryPromise = recovery;
  return recovery;
}

async function loadFutureRadarJobPage(page, force = false, { scroll = true, delayMs = 0 } = {}) {
  if (!state.token) return false;
  const total = state.futureRadar.view === "companies" ? state.futureRadar.totalCompanies : state.futureRadar.totalJobs;
  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, state.futureRadar.pageSize)));
  const requested = Math.max(1, Number(page) || 1);
  const nextPage = force ? requested : Math.min(totalPages, requested);
  const query = futureRadarJobsQuery(nextPage);
  if (state.futureRadar.jobsLoading && state.futureRadar.jobsRequestQuery === query) {
    return state.futureRadar.jobsRequestPromise || false;
  }
  if (!force && (state.futureRadar.jobsLoading || nextPage === state.futureRadar.page)) return false;
  const requestId = ++state.futureRadar.jobsRequestId;
  const superseded = Object.assign(new Error("筛选已切换。"), { code: "REQUEST_SUPERSEDED" });
  state.futureRadar.jobsRequestController?.abort(superseded);
  state.futureRadar.pollOpportunityController?.abort(superseded);
  resetFutureRadarCompanyExpansions();
  const controller = new AbortController();
  state.futureRadar.jobsRequestController = controller;
  state.futureRadar.jobsRequestQuery = query;
  state.futureRadar.page = nextPage;
  state.futureRadar.jobsError = "";
  state.futureRadar.jobsLoading = true;
  setFutureRadarLoading(true);
  renderFutureRadarOpportunityOverview();
  if (!state.futureRadar.jobsLoaded || futureRadarSelectionIsPending()) {
    renderRecruitmentJobs(state.futureRadar.jobs);
  }
  const current = () => requestId === state.futureRadar.jobsRequestId && !controller.signal.aborted;
  // Assign the promise before starting the read, so even same-turn callers can
  // share this request. No cached page is treated as the complete ranked pool.
  const promise = Promise.resolve().then(async () => {
    try {
      await waitForFutureRadarSelection(controller.signal, delayMs);
      if (!current()) return false;
      const payload = await api(`/future-radar/opportunities?${query}`, {
        timeoutMs: FUTURE_RADAR_OPPORTUNITY_READ_TIMEOUT_MS,
        signal: controller.signal,
      });
      if (!current()) return false;
      state.futureRadar.jobsLoading = false;
      if (!applyFutureRadarJobsPayload(payload, query)) {
        throw Object.assign(new Error("机会池返回了不匹配的筛选结果，请重试。"), {
          code: "OPPORTUNITY_PROJECTION_MISMATCH",
        });
      }
      const displayJobs = futureRadarDisplayJobs(state.recruitmentJobs);
      renderRecruitmentJobs(displayJobs);
      renderRecruitmentDeadlineAlerts(filterRecruitmentByStarfield(displayJobs));
      if (scroll) elements.recruitmentJobs.scrollIntoView({ behavior: "smooth", block: "start" });
      return true;
    } catch (error) {
      if (current()) {
        state.futureRadar.jobsLoading = false;
        state.futureRadar.jobsUnavailable = [404, 501].includes(Number(error.status));
        setFutureRadarLoading(false, recordFutureRadarOpportunityFailure(error));
        renderFutureRadarOpportunityOverview();
        renderRecruitmentJobs(state.futureRadar.jobs);
      }
      return false;
    } finally {
      if (requestId === state.futureRadar.jobsRequestId) {
        state.futureRadar.jobsLoading = false;
        state.futureRadar.jobsRequestController = null;
        state.futureRadar.jobsRequestPromise = null;
        setFutureRadarLoading(false, elements.futureRadarError?.textContent || "");
      }
    }
  });
  state.futureRadar.jobsRequestPromise = promise;
  return promise;
}

function applyIncrementalRadarMetrics(events) {
  if (!events.length) return;
  const dashboard = { ...(state.futureRadar.dashboard || {}) };
  const countKeys = {
    new_jobs: ["new", ["NEW", "JOB_DISCOVERED"]],
    updated_jobs: ["updated", ["UPDATED", "JOB_UPDATED", "REOPENED"]],
    closed_jobs: ["closed", ["CLOSED", "JOB_CLOSED"]],
    programs: ["programs", ["PROGRAM_DISCOVERED"]],
    verified_jobs: ["verified", ["VERIFIED", "OFFICIAL_SOURCE_FOUND"]],
  };
  Object.entries(countKeys).forEach(([key, [countKey, types]]) => {
    const increase = events.filter((event) => types.includes(String(event.event_type || event.type || "").toUpperCase())).length;
    if (increase) dashboard[key] = radarNumber(dashboard, [key, `counts.${countKey}`], 0) + increase;
  });
  dashboard.last_scan_at = events.map(eventTimestamp).filter(Boolean).sort().at(-1) || dashboard.last_scan_at;
  renderFutureRadarDashboard(dashboard);
}

async function loadFutureRadarSnapshot() {
  if (!state.token) return false;
  const sessionToken = state.token;
  const snapshotRequestId = (state.futureRadar.snapshotRequestId || 0) + 1;
  state.futureRadar.snapshotRequestId = snapshotRequestId;
  renderFutureRadarPipelineSummary({ loading: true, stages: [
    { id: "ingest", label: "数据接入", count: null, status: "loading" },
    { id: "extract", label: "结构化抽取", count: null, status: "loading" },
    { id: "validate", label: "规则校验", count: null, status: "loading" },
    { id: "prioritize", label: "优先级评估", count: null, status: "loading" },
    { id: "deliver", label: "结果推送", count: null, status: "loading" },
  ] });
  // Opportunity results render as soon as that read completes, independently
  // of slower source/program/run metadata. It shares the filter request owner.
  const jobs = loadFutureRadarJobPage(state.futureRadar.page, true, { scroll: false });
  const jobsRequestId = state.futureRadar.jobsRequestId;
  const sourcesRequestId = state.futureRadar.sourcesRequestId = (state.futureRadar.sourcesRequestId || 0) + 1;
  const requests = [
    ["dashboard", readFutureRadarDashboard({ timeoutMs: 60000 }).then((payload) => {
      if (sessionToken === state.token && snapshotRequestId === state.futureRadar.snapshotRequestId) {
        state.futureRadar.dashboard = payload;
        renderFutureRadarDashboard(payload);
      }
      return payload;
    })],
    ["pipeline", api("/future-radar/pipeline-summary").then((payload) => {
      if (sessionToken === state.token && snapshotRequestId === state.futureRadar.snapshotRequestId) renderFutureRadarPipelineSummary(payload);
      return payload;
    }).catch((error) => {
      if (sessionToken === state.token && snapshotRequestId === state.futureRadar.snapshotRequestId) renderFutureRadarPipelineSummary(null);
      throw error;
    })],
    ["jobs", jobs],
    ["programs", api("/future-radar/programs")],
    ["events", api("/future-radar/events?limit=50")],
    ["sources", api("/future-radar/sources?enabled=true").then((payload) => {
      if (sessionToken === state.token && snapshotRequestId === state.futureRadar.snapshotRequestId && sourcesRequestId === state.futureRadar.sourcesRequestId) {
        state.futureRadar.sources = radarCollection(payload, ["sources"]);
        state.futureRadar.sourcesLoaded = true;
        syncFutureRadarSourceFilter();
        renderFutureRadarSources();
        renderFutureRadarDashboard(state.futureRadar.dashboard || {});
      }
      return payload;
    })],
    ["runs", api("/future-radar/runs")],
  ];
  const results = await Promise.allSettled(requests.map(([, request]) => request));
  if (sessionToken !== state.token || snapshotRequestId !== state.futureRadar.snapshotRequestId) return false;
  const failures = [];
  results.forEach((result, index) => {
    const key = requests[index][0];
    if (result.status === "rejected") {
      failures.push(key);
      return;
    }
    const payload = result.value;
    if (key === "dashboard") {
      state.futureRadar.dashboard = payload;
      renderFutureRadarDashboard(payload);
    } else if (key === "jobs") {
      if (!payload) failures.push("jobs");
    } else if (key === "programs") {
      state.futureRadar.programs = radarCollection(payload, ["programs"]);
      syncFutureRadarProgramFilter();
      renderFutureRadarPrograms();
    } else if (key === "events") {
      mergeFutureRadarEvents(radarCollection(payload, ["events", "changes"]), payload);
      renderFutureRadarEvents();
    } else if (key === "sources") {
      // Already rendered independently above. Never replay an old snapshot
      // over a newer targeted retry while waiting for slow opportunity reads.
    } else if (key === "runs") {
      state.futureRadar.runs = radarCollection(payload, ["runs"]);
      renderFutureRadarRuns();
    }
  });
  if (failures.includes("dashboard") && state.futureRadar.sources.length) {
    const healthy = state.futureRadar.sources.filter((source) => radarStatusClass(source.status || source.health) === "healthy").length;
    renderFutureRadarDashboard({ healthy_sources: healthy, total_sources: state.futureRadar.sources.length });
  } else if (state.futureRadar.dashboard) {
    renderFutureRadarDashboard(state.futureRadar.dashboard);
  }
  // Never repaint a saved page under a newer in-flight T/category selection.
  // loadFutureRadarJobPage alone owns opportunity success/failure rendering.
  if (jobsRequestId === state.futureRadar.jobsRequestId) {
    renderFutureRadarOpportunityOverview();
    setFutureRadarLoading(false, state.futureRadar.jobsError || (failures.length ? `部分情报暂时不可用：${failures.join("、")}。现有数据已保留。` : ""));
  }
  return !failures.includes("jobs");
}

async function pollFutureRadarEvents() {
  if (!state.token || state.futureRadar.polling || !elements.recruitmentDialog?.open || document.hidden) return;
  const metadataAllowed = !radarPollingGate.suspended() && radarPollingGate.delay() <= 0;
  const opportunitiesAllowed = !state.futureRadar.jobsLoading
    && !radarOpportunityPollingGate.suspended() && radarOpportunityPollingGate.delay() <= 0;
  if (!metadataAllowed && !opportunitiesAllowed) return;
  const sessionToken = state.token;
  const controller = opportunitiesAllowed ? new AbortController() : null;
  state.futureRadar.pollOpportunityController = controller;
  state.futureRadar.polling = true;
  try {
    const cursor = state.futureRadar.opportunityChangeCursor ?? state.futureRadar.lastEventId;
    const query = cursor == null ? "?limit=50" : `?limit=50&cursor=${encodeURIComponent(cursor)}`;
    const opportunityQuery = futureRadarJobsQuery();
    const jobsRequestId = state.futureRadar.jobsRequestId;
    const [payload, dashboard] = await Promise.all([
      metadataAllowed ? api(`/future-radar/changes${query}`).catch(() => null) : Promise.resolve(null),
      metadataAllowed && state.futureRadar.activeRunTypes.size
        ? readFutureRadarDashboard().catch(() => null)
        : Promise.resolve(null),
    ]);
    if (sessionToken !== state.token || controller?.signal.aborted
      || state.futureRadar.jobsRequestId !== jobsRequestId
      || futureRadarJobsQuery() !== opportunityQuery) return;
    if (dashboard) renderFutureRadarDashboard(dashboard);
    const shouldRefreshOpportunities = opportunitiesAllowed && (
      !state.futureRadar.jobsLoaded || Boolean(state.futureRadar.jobsError)
      || payload?.full_sync_required === true
    );
    let opportunityPayload = null;
    let opportunityError = null;
    if (shouldRefreshOpportunities) {
      opportunityPayload = await api(`/future-radar/opportunities?${opportunityQuery}`, {
        timeoutMs: FUTURE_RADAR_OPPORTUNITY_READ_TIMEOUT_MS,
        signal: controller.signal,
      }).catch((error) => { opportunityError = error; return null; });
    }
    // Navigation or filter changes made during polling always win over it.
    if (opportunityPayload && !state.futureRadar.jobsLoading
      && state.futureRadar.jobsRequestId === jobsRequestId
      && futureRadarJobsQuery() === opportunityQuery) {
      const companiesView = state.futureRadar.view === "companies";
      const incomingJobs = radarCollection(opportunityPayload, companiesView ? ["companies"] : ["opportunities", "jobs"]);
      const listChanged = !state.futureRadar.jobsLoaded || Boolean(state.futureRadar.jobsError)
        || JSON.stringify(incomingJobs) !== JSON.stringify(companiesView ? state.futureRadar.companies : state.futureRadar.jobs)
        || JSON.stringify(opportunityPayload.stats || {}) !== JSON.stringify(state.futureRadar.opportunityStats);
      const applied = applyFutureRadarJobsPayload(opportunityPayload, opportunityQuery);
      if (applied && listChanged) {
        renderRecruitmentJobs(state.futureRadar.jobs);
        renderRecruitmentDeadlineAlerts(state.futureRadar.jobs);
      }
    }
    if (!opportunityPayload && payload && !state.futureRadar.jobsLoading
      && state.futureRadar.jobsRequestId === jobsRequestId
      && futureRadarJobsQuery() === opportunityQuery) {
      const result = applyFutureRadarChangePayload(payload);
      if (result.fullSyncRequired && opportunitiesAllowed) {
        opportunityPayload = await api(`/future-radar/opportunities?${opportunityQuery}`, {
          timeoutMs: FUTURE_RADAR_OPPORTUNITY_READ_TIMEOUT_MS,
          signal: controller.signal,
        }).catch((error) => { opportunityError = error; return null; });
        if (opportunityPayload && !state.futureRadar.jobsLoading
          && state.futureRadar.jobsRequestId === jobsRequestId
          && futureRadarJobsQuery() === opportunityQuery) {
          applyFutureRadarJobsPayload(opportunityPayload, opportunityQuery);
          renderRecruitmentJobs(state.futureRadar.jobs);
          renderRecruitmentDeadlineAlerts(state.futureRadar.jobs);
        }
      }
    }
    if (opportunityError && !state.futureRadar.jobsLoading
      && state.futureRadar.jobsRequestId === jobsRequestId
      && futureRadarJobsQuery() === opportunityQuery) {
      const previousError = state.futureRadar.jobsError;
      const message = recordFutureRadarOpportunityFailure(opportunityError);
      setFutureRadarLoading(false, message);
      renderFutureRadarOpportunityOverview();
      if (message !== previousError) renderRecruitmentJobs(state.futureRadar.jobs);
    }
    if (!payload && !opportunityPayload && !state.futureRadar.jobsLoading) throw new Error("Radar poll unavailable");
    const incoming = radarCollection(payload, ["events"]);
    const knownIds = new Set(state.futureRadar.events.map(eventIdentity));
    const novel = incoming.filter((event) => !knownIds.has(eventIdentity(event)));
    if (incoming.length) mergeFutureRadarEvents(incoming, payload);
    if (novel.length) {
      renderFutureRadarEvents();
      if (payload?.dashboard) renderFutureRadarDashboard(payload.dashboard);
      else applyIncrementalRadarMetrics(novel);
      if (!state.futureRadar.jobsError) {
        elements.futureRadarLiveState.className = "radar-live-state healthy";
        elements.futureRadarLiveState.replaceChildren(makeElement("i"), document.createTextNode(`刚接收 ${novel.length} 条新情报`));
      }
    }
    if (state.futureRadar.jobsError) {
      elements.futureRadarLiveState.className = "radar-live-state warning";
      elements.futureRadarLiveState.replaceChildren(makeElement("i"), document.createTextNode("主机会池暂时无法刷新"));
    }
  } catch (error) {
    if (sessionToken !== state.token || controller?.signal.aborted) return;
    elements.futureRadarLiveState.className = "radar-live-state warning";
    elements.futureRadarLiveState.replaceChildren(makeElement("i"), document.createTextNode("增量链路暂时离线"));
  } finally {
    if (state.futureRadar.pollOpportunityController === controller) state.futureRadar.pollOpportunityController = null;
    if (sessionToken === state.token) state.futureRadar.polling = false;
  }
}

function stopFutureRadarPolling() {
  window.clearInterval(state.futureRadar.pollingTimer);
  state.futureRadar.pollingTimer = null;
  FUTURE_RADAR_SCAN_TYPES.forEach(stopFutureRadarRunStatusPolling);
}

function startFutureRadarPolling() {
  stopFutureRadarPolling();
  if (!state.token || !elements.recruitmentDialog?.open || document.hidden) return;
  resumeFutureRadarRunStatusPolling();
  state.futureRadar.pollingTimer = window.setInterval(() => {
    // A transport pause expires automatically. This only resumes stored
    // server-status reads; it never starts a scan or invokes a model.
    resumeFutureRadarRunStatusPolling();
    pollFutureRadarEvents();
  }, FUTURE_RADAR_POLL_INTERVAL_MS);
}

async function runFutureRadarNow(scanType = "quick") {
  if (!FUTURE_RADAR_SCAN_TYPES.includes(scanType)) return;
  if (state.futureRadar.runStarting[scanType] || state.futureRadar.activeRunTypes.has(scanType)) return;
  const existingDelay = futureRadarDelayRemaining(scanType);
  if (existingDelay > 0) {
    setFutureRadarActionStatus(`扫描已完成；前端防误触将在 ${existingDelay} 秒后解除。`, "healthy");
    return;
  }
  state.futureRadar.runStarting[scanType] = true;
  renderFutureRadarRunAvailability();
  setFutureRadarLoading(true, "");
  const scanLabel = scanType === "deep" ? "Deep Scan" : "Quick Scan";
  setFutureRadarActionStatus(scanType === "deep"
    ? "Deep Scan 正在寻找新的招聘项目与官方入口；同类型运行不会重复创建…"
    : "Quick Scan 正在核对已知官网、ATS、API 与招聘页面；同类型运行不会重复创建…", "running");
  try {
    stopFutureRadarRunStatusPolling(scanType);
    radarPollingGate.invalidateDashboard();
    const run = await api("/future-radar/run", {
      method: "POST",
      body: JSON.stringify({ scan_type: scanType }),
      timeoutMs: 120_000,
    });
    // A completed manual run proves the service is reachable again. Release
    // any persisted read suspension before loading its result.
    resumeFutureRadarReadGates();
    radarPollingGate.invalidateDashboard();
    setFutureRadarActionStatus(`${scanLabel} 已返回，正在刷新岗位池、信源健康与变化记录…`, "running");
    const snapshotReadable = await loadFutureRadarSnapshot();
    const runResultCopy = snapshotReadable
      ? futureRadarRunSuccessCopy(run, state.futureRadar.totalJobs)
      : "扫描已完成，但最新岗位池暂时无法重新读取；页面保留现有结果。";
    const resultCopy = `${scanLabel}：${runResultCopy}`;
    const tone = snapshotReadable ? futureRadarRunTone(run) : "warning";
    showToast(resultCopy, 7000);
    startFutureRadarRunDelay(scanType, FUTURE_RADAR_MANUAL_DEBOUNCE_SECONDS, resultCopy, tone);
  } catch (error) {
    const copy = futureRadarRunErrorCopy(error, scanType);
    const tone = [409, 429].includes(Number(error.status)) ? "warning" : "error";
    const timedOut = /请求超时|timed?\s*out|timeout/i.test(String(error.message || ""));
    if (timedOut) {
      const trackingCopy = `${scanLabel} 的前端请求窗口已结束；正在查询服务端运行锁，扫描不会被重复启动。`;
      setFutureRadarLoading(true, "");
      showToast(trackingCopy, 6500);
      setFutureRadarActionStatus(trackingCopy, "running");
      startFutureRadarRunStatusPolling(scanType);
    } else if (Number(error.status) === 409) {
      setFutureRadarLoading(true, "");
      showToast(copy, 6500);
      setFutureRadarActionStatus(copy, tone);
      startFutureRadarRunStatusPolling(scanType);
    } else {
      setFutureRadarLoading(false, copy);
      showToast(copy, 6500);
      setFutureRadarActionStatus(copy, tone);
    }
  } finally {
    state.futureRadar.runStarting[scanType] = false;
    renderFutureRadarDashboard(state.futureRadar.dashboard || {});
  }
}

function renderRecruitmentProfile(profile) {
  if (!profile) return;
  elements.recruitmentRoles.value = (profile.desired_roles || []).join("，");
  elements.recruitmentIndustries.value = (profile.industries || []).join("，");
  elements.recruitmentLocations.value = (profile.locations || []).join("，");
  const selectedEmployerTypes = new Set(
    (profile.employer_types || []).map(canonicalStarfieldCode).filter(Boolean),
  );
  document.querySelectorAll(".recruitment-checks input").forEach((input) => {
    input.checked = selectedEmployerTypes.has(input.value);
  });
}

function recruitmentWatchStatus(watch) {
  if (watch.last_status === "error" || watch.error || watch.last_error) return "暂时无法读取";
  if (watchHasFreshChange(watch)) return "官网内容有变化 · 待核对";
  if (watch.last_status === "baseline") return "基线已建立";
  if (watch.last_checked_at) return "已核对 · 暂无变化";
  return "等待首次建立基线";
}

async function loadRecruitmentWatches() {
  const token = state.token;
  const status = document.getElementById("watch-console-status");
  if (status) status.textContent = "正在读取已建立哨站";
  try {
    const data = await api("/recruitment/watches");
    if (token !== state.token) return;
    state.recruitmentWatches = data.watches || [];
    renderRecruitmentWatches(state.recruitmentWatches);
    if (state.recruitmentHomePreview) {
      renderHomeRecruitmentAlerts(state.recruitmentHomePreview.jobs, state.recruitmentWatches, state.recruitmentHomePreview);
    }
  } catch (_) {
    if (token !== state.token) return;
    if (status) status.textContent = "哨站状态暂时无法读取";
    const retry = makeElement("button", "job-watch-button", "重新读取哨站");
    retry.type = "button";
    retry.addEventListener("click", () => loadRecruitmentWatches());
    elements.recruitmentWatchList.replaceChildren(retry);
  }
}

function renderRecruitmentWatches(watches = []) {
  elements.recruitmentWatchList.replaceChildren();
  const status = document.getElementById("watch-console-status");
  if (status) status.textContent = watches.length ? `${watches.length} 个已建立哨站 · 状态见下方` : "尚未建立哨站";
  if (!watches.length) {
    elements.recruitmentWatchList.appendChild(makeElement("div", "watch-empty-dock", "＋ 尚无已建立哨站 · 输入企业名称连接关注目标"));
    return;
  }
  watches.forEach((watch) => {
    const card = document.createElement("article");
    card.className = `watch-card${watchHasFreshChange(watch) ? " changed" : ""}${watch.last_status === "error" ? " unavailable" : ""}`;
    const top = makeElement("div", "watch-card-top");
    const copy = document.createElement("div");
    if (watch.watch_type === "company") {
      copy.append(
        makeElement("strong", "", watch.company_name || watch.name || "企业机会池"),
        makeElement("small", "watch-target-copy", "公开机会信号追踪"),
      );
    } else {
      const link = makeElement("a", "", watch.url || "");
      link.href = watch.url;
      link.target = "_blank";
      link.rel = "noreferrer";
      copy.append(makeElement("strong", "", watch.name || "企业公开页面"), link);
    }
    const actions = makeElement("div", "watch-card-actions");
    if (watchHasFreshChange(watch)) {
      const acknowledge = makeElement("button", "watch-acknowledge", "已核对");
      acknowledge.type = "button";
      acknowledge.addEventListener("click", () => acknowledgeRecruitmentWatch(watch.id, watch.change_version || 0));
      actions.appendChild(acknowledge);
    }
    const remove = makeElement("button", "watch-delete", "×");
    remove.type = "button";
    remove.title = "停止监控";
    remove.addEventListener("click", () => deleteRecruitmentWatch(watch.id));
    actions.appendChild(remove);
    top.append(copy, actions);
    const statuses = makeElement("div", "watch-card-status");
    statuses.appendChild(makeElement("span", "", recruitmentWatchStatus(watch)));
    const checkedAt = watch.last_checked_at ? new Date(watch.last_checked_at).toLocaleString("zh-CN", { hour12: false }) : "尚未检查";
    statuses.appendChild(makeElement("span", "", checkedAt));
    const keywordList = Array.isArray(watch.keywords) ? watch.keywords : [];
    const excerpt = watch.excerpt || watch.change_excerpt || (
      watch.watch_type === "company"
        ? (keywordList.length ? `已在机会池中追踪：${keywordList.join(" · ")}` : "新机会进入信号池后自动提示。")
        : (keywordList.length ? `关注：${keywordList.join(" · ")}` : "系统只比较公开网页文本指纹，不调用模型。")
    );
    card.append(top, statuses, makeElement("p", "", excerpt));
    elements.recruitmentWatchList.appendChild(card);
  });
}

async function addRecruitmentWatch(event) {
  event.preventDefault();
  if (!elements.recruitmentWatchForm.reportValidity()) return;
  elements.recruitmentWatchAdd.disabled = true;
  elements.recruitmentWatchAdd.querySelector("span").textContent = "正在建立基线…";
  elements.recruitmentError.textContent = "";
  try {
    const createdWatch = await api("/recruitment/watches", {
      method: "POST",
      timeoutMs: 12000,
      body: JSON.stringify({
        company_name: elements.recruitmentWatchCompany.value.trim(),
      }),
    });
    elements.recruitmentWatchForm.reset();
    await refreshRecruitment();
    showToast(
      createdWatch.last_status === "error"
        ? "已加入动态雷达，但首次基线尚未建立；请稍后刷新重试。"
        : "已加入动态雷达；首次内容作为基线，不会误报变化。",
      5000,
    );
  } catch (error) {
    elements.recruitmentError.textContent = translateError(error.message);
  } finally {
    elements.recruitmentWatchAdd.disabled = false;
    elements.recruitmentWatchAdd.querySelector("span").textContent = "建立信号哨站";
  }
}

async function deleteRecruitmentWatch(watchId) {
  try {
    await api(`/recruitment/watches/${encodeURIComponent(watchId)}`, { method: "DELETE" });
    await refreshRecruitment();
    showToast("已停止监控这个页面。", 3000);
  } catch (error) {
    elements.recruitmentError.textContent = translateError(error.message);
  }
}

async function acknowledgeRecruitmentWatch(watchId, changeVersion) {
  try {
    await api(`/recruitment/watches/${encodeURIComponent(watchId)}/acknowledge`, {
      method: "POST",
      body: JSON.stringify({ change_version: changeVersion }),
    });
    await refreshRecruitment();
    showToast("已标记为核对完成；下次页面变化会再次提醒。", 3500);
  } catch (error) {
    elements.recruitmentError.textContent = translateError(error.message);
  }
}

async function loadRecruitmentMonitors() {
  const container = elements.recruitmentMonitorPools;
  container.replaceChildren(makeElement("p", "", "正在读取机构名录…"));
  try {
    const data = await api("/recruitment/monitor-pools");
    renderRecruitmentMonitors(data.monitor_pools || []);
  } catch (error) {
    container.replaceChildren(makeElement("p", "", "机构名录暂时无法读取，请重试。"));
    const retry = makeElement("button", "job-watch-button", "重新读取星域导航");
    retry.type = "button";
    retry.addEventListener("click", () => loadRecruitmentMonitors());
    container.appendChild(retry);
  }
}

function renderRecruitmentMonitors(pools = []) {
  renderRadarConstellation(elements.recruitmentMonitorPools, pools);
}

function renderRecruitmentDeadlineAlerts(jobs) {
  const companyView = state.futureRadar.jobsAppliedView === "companies";
  if (companyView) jobs = state.futureRadar.deadlineJobs || [];
  elements.recruitmentDeadlineAlerts.replaceChildren();
  if (futureRadarSelectionIsPending()) return;
  const reviewJobs = jobs.filter((job) => ["pending", "conflicted", "failed", "unknown"].includes(recruitmentVerification(job)));
  // ChatGPT-screened announcements already carry useful source dates. Surface
  // them immediately and label their evidence level instead of hiding them
  // until a later official-site verification pass.
  const datedCandidates = jobs
    .filter((job) => ["verified", "source_screened"].includes(recruitmentVerification(job)))
    .map((job) => ({ ...job, days_left: recruitmentDaysLeft(job) }));
  const urgent = datedCandidates
    .filter((job) => Number.isInteger(job.days_left) && job.days_left >= 0 && job.days_left <= 15)
    .sort((left, right) => left.days_left - right.days_left || String(left.company).localeCompare(String(right.company), "zh-CN"));
  const visibleClosingSoon = jobs.filter((job) => {
    const daysLeft = recruitmentDaysLeft(job);
    return Number.isInteger(daysLeft) && daysLeft >= 0 && daysLeft <= 15;
  }).length;
  const closingMetric = elements.futureRadarDashboard?.querySelector(".metric-closing-soon");
  if (closingMetric && visibleClosingSoon && radarNumber(state.futureRadar.dashboard, ["closing_soon", "closing_soon_jobs", "counts.closing_soon"]) === 0) {
    closingMetric.querySelector("strong").textContent = String(visibleClosingSoon);
    closingMetric.querySelector("span").textContent = "当前列表 15 天内";
    closingMetric.title = `当前机会列表有 ${visibleClosingSoon} 个岗位将在 15 天内截止；点击查看。`;
  }
  const dated = datedCandidates.filter((job) => Number.isInteger(job.days_left) && job.days_left >= 0);
  const urgentVerified = urgent.filter((job) => recruitmentVerification(job) === "verified").length;
  const urgentScreened = urgent.length - urgentVerified;
  const dashboardClosingSoon = valueAtPaths(state.futureRadar.dashboard, ["closing_soon", "closing_soon_jobs", "counts.closing_soon"]);
  const knownClosingSoon = dashboardClosingSoon == null ? null : Number(dashboardClosingSoon);
  const heading = document.createElement("strong");
  heading.textContent = urgent.length
    ? `${companyView ? "当前筛选近期时间窗（最多 12 条）" : "本页时间窗预警"} · ${urgent.length} 个有来源日期的机会将在 15 天内关闭（官网确认 ${urgentVerified} · GPT 待复核 ${urgentScreened}）`
    : dated.length
      ? "时间窗预警 · 暂无 15 天内关闭的有来源日期机会"
      : Number.isFinite(knownClosingSoon) && knownClosingSoon > 0
        ? `时间窗预警 · 已统计 ${knownClosingSoon} 个机会将在 15 天内关闭；完整列表加载后显示名称、日期与来源依据`
        : "时间窗预警 · 当前已同步公告尚未提供可读取的截止日；后续同步会继续补全";
  const deadlineFilterActive = Boolean(state.futureRadar.filters.closing_after || state.futureRadar.filters.closing_before || state.futureRadar.filters.sort === "closing");
  const returnToPool = deadlineFilterActive
    ? makeElement("button", "deadline-return-pool", "返回全部机会池（清除筛选）")
    : null;
  if (returnToPool) {
    returnToPool.type = "button";
    returnToPool.addEventListener("click", resetFutureRadarFilters);
  }
  const list = document.createElement("div");
  urgent.forEach((job) => {
    const item = document.createElement("a");
    item.href = recruitmentJobUrl(job) || "#";
    item.target = "_blank";
    item.rel = "noreferrer";
    const evidence = recruitmentVerification(job) === "verified" ? "官网确认" : "GPT 日期待官网复核";
    item.textContent = `${job.company}｜${job.title}｜${job.days_left === 0 ? "今天截止" : `${job.days_left} 天后截止`}｜${evidence}`;
    list.appendChild(item);
  });
  if (urgent.length) {
    const reveal = makeElement("button", "deadline-reveal-button", `查看即将截止的 ${urgent.length} 个机会`);
    reveal.type = "button";
    list.hidden = true;
    reveal.addEventListener("click", () => {
      list.hidden = !list.hidden;
      reveal.textContent = list.hidden ? `查看即将截止的 ${urgent.length} 个机会` : "收起即将截止机会";
    });
    const actions = document.createElement("div");
    actions.className = "deadline-alert-actions";
    actions.append(reveal);
    if (returnToPool) actions.append(returnToPool);
    elements.recruitmentDeadlineAlerts.append(heading, actions, list);
  } else {
    elements.recruitmentDeadlineAlerts.append(heading);
    if (returnToPool) elements.recruitmentDeadlineAlerts.append(returnToPool);
    elements.recruitmentDeadlineAlerts.append(list);
  }
  if (reviewJobs.length) {
    const note = document.createElement("small");
    note.className = "recruitment-review-note";
    note.textContent = `本页另有 ${reviewJobs.length} 个尚未筛选完成的聊天 / 搜索线索；其日期只在来源可追溯时进入预警。`;
    elements.recruitmentDeadlineAlerts.append(note);
  }
}

function selectedRecruitmentStarfields() {
  return [...document.querySelectorAll(".recruitment-checks input:checked")].map((input) => input.value);
}

function filterRecruitmentByStarfield(jobs) {
  return filterJobsByStarfields(jobs, selectedRecruitmentStarfields());
}

function recruitmentJobUrl(job) {
  return futureRadarPublicOpportunityUrl(job);
}

function recruitmentDaysLeft(job) {
  if (Number.isInteger(job.days_left)) return job.days_left;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(job.closing_date || "")) return null;
  const [year, month, day] = job.closing_date.split("-").map(Number);
  const now = new Date();
  return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000);
}

function recruitmentVerification(job) {
  const explicit = job.verification_status || job.verification;
  if (explicit) return String(explicit).toLowerCase();
  const tags = new Set(job.tags || []);
  if (tags.has("待官方核验") || tags.has("待打开核对")) return "pending";
  if (tags.has("链接已验证") || tags.has("标题已验证")) return "verified";
  if (job.last_verified_at) return "verified";
  return "unknown";
}

function sourceDisplayValue(value, fallback) {
  if (Array.isArray(value)) {
    return value.map((item) => typeof item === "string" ? item : (item?.name || item?.source_name || item?.title)).filter(Boolean).join(" · ") || fallback;
  }
  if (value && typeof value === "object") return value.name || value.source_name || value.title || fallback;
  return value || fallback;
}

function futureRadarDisplayJobs() {
  if (!state.futureRadar.jobsLoaded) return [];
  // The unified API already deduplicates legacy, ChatGPT and search records.
  // Appending legacy rows here would corrupt pagination and filtered totals.
  return state.futureRadar.jobs;
}

function finiteRadarScore(value) {
  if (value == null || value === "") return null;
  const score = Number(value);
  return Number.isFinite(score) ? score : null;
}

function recruitmentScoringFactors(job) {
  return formatScoringFactors(job.scoring_factors);
}

function selectRecruitmentTier(tier) {
  if (!["BALANCED", "FOCUS", "ALL", ...TIER_CODES, "UNRANKED", "BELOW_PRIORITY"].includes(tier)) return false;
  if (state.recruitmentTierFilter === tier && !state.futureRadar.jobsError
    && (state.futureRadar.jobsLoading || state.futureRadar.jobsLoaded)) {
    return state.futureRadar.jobsRequestPromise || false;
  }
  state.recruitmentTierFilter = tier;
  state.futureRadar.page = 1;
  return loadFutureRadarJobPage(1, true, { scroll: false, delayMs: 140 });
}

function renderRecruitmentJobs(jobs) {
  elements.recruitmentJobs.replaceChildren();
  elements.recruitmentJobs.setAttribute("aria-busy", String(state.futureRadar.jobsLoading));
  if (!state.futureRadar.jobsLoaded) {
    const notice = makeElement("div", "empty-list");
    notice.append(
      makeElement("strong", "", state.futureRadar.jobsError ? "主机会池加载失败" : "正在读取主机会池…"),
      makeElement("p", "", state.futureRadar.jobsError || `正在读取聊天线索、搜索发现与官网确认的机会。${futureRadarOpportunityReadHint()}`),
    );
    if (state.futureRadar.jobsError) {
      const retry = makeElement("button", "radar-pool-retry", "重试加载主机会池");
      retry.type = "button";
      retry.addEventListener("click", () => retryFutureRadarOpportunities());
      notice.appendChild(retry);
    }
    elements.recruitmentJobs.appendChild(notice);
    return;
  }
  const showingSavedSnapshot = Boolean(state.futureRadar.jobsError);
  const selectedTier = showingSavedSnapshot
    ? state.futureRadar.jobsAppliedTier || "BALANCED" : state.recruitmentTierFilter;
  const pendingSelection = futureRadarSelectionIsPending();
  if (showingSavedSnapshot) {
    elements.recruitmentJobs.appendChild(makeElement("p", "radar-load-error", state.futureRadar.jobsError));
  }
  elements.recruitmentJobs.appendChild(createFutureRadarViewSelector());
  const sourceJobs = futureRadarDisplayJobs(jobs);
  const starfieldJobs = showingSavedSnapshot || pendingSelection ? sourceJobs : filterRecruitmentByStarfield(sourceJobs);
  const { priorityJobs, belowPriorityJobs, invalidJobs } = partitionJobsByPriority(starfieldJobs);
  const availableJobs = [...priorityJobs, ...invalidJobs.map((job) => ({ ...job, tier_code: null }))];
  const opportunityStats = state.futureRadar.opportunityStats || {};
  const globalTierCounts = opportunityStats.tier_counts;
  const statCount = (value) => value == null || value === "" || !Number.isFinite(Number(value)) || Number(value) < 0
    ? null : Math.floor(Number(value));
  const countCopy = (value) => value == null ? "—" : value.toLocaleString("zh-CN");
  const tierCount = (tier) => globalTierCounts && Object.hasOwn(globalTierCounts, tier)
    ? statCount(globalTierCounts[tier]) : null;
  // These are full-scope server statistics. Never substitute the current page
  // length, which would make a capped or paginated view look like a pool total.
  const balancedCount = statCount(opportunityStats.balanced_total);
  const focusCount = statCount(opportunityStats.priority_total);
  const allCount = statCount(opportunityStats.matching_total);
  const belowCount = statCount(opportunityStats.secondary_total);
  const tierDefinitions = [
    ["T0", "终极目标", "90–100"], ["T0.5", "准终极", "85–89"],
    ["T1", "核心主申", "80–84"], ["T1.5", "高质量重点", "75–79"],
    ["T2", "值得申请", "70–74"], ["T2.5", "稳健补充", "65–69"], ["T3", "低优先级", "60–64"],
  ];
  const tierOrder = [...TIER_CODES];
  const tierSummary = makeElement("div", "job-tier-summary");
  const balancedButton = makeElement("button", "job-tier-summary-item BALANCED");
  balancedButton.type = "button";
  balancedButton.dataset.tier = "BALANCED";
  balancedButton.title = "跨星域与企业均衡展示高价值机会；仅调整默认浏览，不删除记录或改变 T 级";
  balancedButton.setAttribute("aria-pressed", String(selectedTier === "BALANCED"));
  balancedButton.classList.toggle("active", selectedTier === "BALANCED");
  balancedButton.append(makeElement("b", "", "均衡精选"), makeElement("small", "", `${countCopy(balancedCount)} 个`));
  balancedButton.addEventListener("click", () => selectRecruitmentTier("BALANCED"));
  tierSummary.appendChild(balancedButton);
  const focusButton = makeElement("button", "job-tier-summary-item FOCUS");
  focusButton.type = "button";
  focusButton.dataset.tier = "FOCUS";
  focusButton.title = "展示当前条件下全部 T0–T3 与未评分机会，不做行业或企业数量均衡";
  focusButton.setAttribute("aria-pressed", String(selectedTier === "FOCUS"));
  focusButton.classList.toggle("active", selectedTier === "FOCUS");
  focusButton.append(makeElement("b", "", "全部重点"), makeElement("small", "", `${countCopy(focusCount)} 个`));
  focusButton.addEventListener("click", () => selectRecruitmentTier("FOCUS"));
  tierSummary.appendChild(focusButton);
  const allButton = makeElement("button", "job-tier-summary-item ALL", "");
  allButton.type = "button";
  allButton.dataset.tier = "ALL";
  allButton.setAttribute("aria-pressed", String(selectedTier === "ALL"));
  allButton.classList.toggle("active", selectedTier === "ALL");
  allButton.append(
    makeElement("b", "", "全部记录"),
    makeElement("small", "", `${countCopy(allCount)} 个`),
  );
  allButton.addEventListener("click", () => {
    return selectRecruitmentTier("ALL");
  });
  tierSummary.appendChild(allButton);
  tierDefinitions.forEach(([tier, label, range]) => {
    const count = tierCount(tier);
    const tierClass = tier.replace(".", "-");
    const button = makeElement("button", `job-tier-summary-item ${tierClass}`);
    button.type = "button";
    button.dataset.tier = tier;
    button.title = `${label}：综合分 ${range}`;
    button.setAttribute("aria-pressed", String(selectedTier === tier));
    button.setAttribute("aria-busy", String(state.futureRadar.jobsLoading && selectedTier === tier));
    button.classList.toggle("active", selectedTier === tier);
    button.append(makeElement("b", "", tier), makeElement("small", "", `${label} · ${countCopy(count)}`));
    button.addEventListener("click", () => {
      return selectRecruitmentTier(tier);
    });
    tierSummary.appendChild(button);
  });
  const unrankedCount = tierCount("UNRANKED");
  const unrankedButton = makeElement("button", "job-tier-summary-item UNRANKED");
  unrankedButton.type = "button";
  unrankedButton.dataset.tier = "UNRANKED";
  unrankedButton.title = "机会直接展示，现有信息不足时不强行归为 T3";
  unrankedButton.setAttribute("aria-pressed", String(selectedTier === "UNRANKED"));
  unrankedButton.classList.toggle("active", selectedTier === "UNRANKED");
  unrankedButton.append(makeElement("b", "", "未评分"), makeElement("small", "", `${countCopy(unrankedCount)} 个`));
  unrankedButton.addEventListener("click", () => {
    return selectRecruitmentTier("UNRANKED");
  });
  tierSummary.appendChild(unrankedButton);
  {
    const belowButton = makeElement("button", "job-tier-summary-item UNRANKED");
    belowButton.type = "button";
    belowButton.dataset.tier = "BELOW_PRIORITY";
    belowButton.setAttribute("aria-pressed", String(selectedTier === "BELOW_PRIORITY"));
    belowButton.classList.toggle("active", selectedTier === "BELOW_PRIORITY");
    belowButton.append(makeElement("b", "", "次级机会"), makeElement("small", "", `低于 60 分 · ${countCopy(belowCount)}`));
    belowButton.addEventListener("click", () => selectRecruitmentTier("BELOW_PRIORITY"));
    tierSummary.appendChild(belowButton);
  }
  elements.recruitmentJobs.appendChild(tierSummary);
  if (pendingSelection) {
    const loading = makeElement("div", "empty-list");
    loading.setAttribute("role", "status");
    loading.setAttribute("aria-live", "polite");
    loading.append(
      makeElement("strong", "", `正在筛选${futureRadarTierLabel()}…`),
      makeElement("p", "", `正在读取整个机会池的对应结果，数量与列表将同时更新。${futureRadarOpportunityReadHint()}可以继续切换其他级别，旧筛选结果不会作为新结果显示。`),
    );
    elements.recruitmentJobs.appendChild(loading);
    return;
  }
  elements.recruitmentJobs.appendChild(
    makeElement("p", "job-tier-legend", `默认均衡精选 ${countCopy(balancedCount)} 条；全部重点 ${countCopy(focusCount)} 条；全部记录 ${countCopy(allCount)} 条。均衡精选只调整跨星域、跨企业的默认浏览，不删除机会、不改变 T 级；未归类线索可在“全部重点”查看。沿用岗位评价规则：T0 ≥90 · T0.5 85–89 · T1 80–84 · T1.5 75–79 · T2 70–74 · T2.5 65–69 · T3 60–64；信息不足列为“未评分”。`),
  );
  const displayedView = showingSavedSnapshot ? state.futureRadar.jobsAppliedView : state.futureRadar.view;
  if (displayedView === "companies") {
    const companies = state.futureRadar.companies || [];
    elements.recruitmentJobs.append(
      makeElement("p", "job-tier-filter-result", `本页 ${companies.length} 个企业分组 · ${showingSavedSnapshot ? "上次成功快照（原筛选条件）" : "当前筛选"}共 ${state.futureRadar.totalCompanies || 0} 个企业分组 / ${state.futureRadar.totalJobs} 个机会`),
      makeElement("p", "job-tier-legend", selectedTier === "BALANCED"
        ? "企业按星域与企业轮转稳定分页；展开只显示属于同一均衡精选投影的岗位。运营商品牌归组仅用于浏览，不改变实际招聘单位或岗位评分。"
        : "企业按名称稳定分页；展开只显示符合当前 T 级、星域及搜索条件的机会，岗位沿用所选排序。运营商品牌归组仅用于浏览，不改变实际招聘单位或岗位评分；单位未知的线索分别展示。"),
    );
    if (!companies.length) {
      elements.recruitmentJobs.appendChild(makeElement("div", "empty-list", "当前筛选没有匹配企业。可切换 T 级、星域或搜索条件；所有机会仍保留在池中。"));
    } else companies.forEach((company) => elements.recruitmentJobs.appendChild(createFutureRadarCompanyCard(company)));
    return;
  }
  const displayedJobs = ["BALANCED", "FOCUS", "ALL"].includes(selectedTier)
    ? availableJobs
    : selectedTier === "UNRANKED"
      ? availableJobs.filter((job) => jobTierBucket(job) === "UNRANKED")
      : availableJobs.filter((job) => jobTierBucket(job) === selectedTier);
  const showBelowPriority = ["ALL", "BELOW_PRIORITY"].includes(selectedTier) && belowPriorityJobs.length > 0;
  const visibleCount = displayedJobs.length + (showBelowPriority ? belowPriorityJobs.length : 0);
  const matchingTotal = state.futureRadar.jobsLoaded ? state.futureRadar.totalJobs : starfieldJobs.length;
  elements.recruitmentJobs.appendChild(
    makeElement(
      "p",
      "job-tier-filter-result",
      `本页显示 ${visibleCount} 条 · ${showingSavedSnapshot ? `上次成功快照（${futureRadarTierLabel(selectedTier)} · 原筛选条件）` : "当前筛选"}共 ${matchingTotal} 个机会${showingSavedSnapshot || selectedTier === "ALL" ? "" : ` · ${futureRadarTierLabel(selectedTier)}`}`,
    ),
  );
  if (!displayedJobs.length && !showBelowPriority) {
    elements.recruitmentJobs.appendChild(
      makeElement("div", "empty-list", selectedTier === "ALL" ? "当前检索条件下暂无机会。可调整左侧分类或筛选条件；下一轮扫描的新线索会自动出现。" : `当前没有${TIER_CODES.includes(selectedTier) ? " " : ""}${futureRadarTierLabel(selectedTier)}；可以切换其他层级或选择“全部记录”。`),
    );
    return;
  }
  if (!displayedJobs.length && showBelowPriority) {
    elements.recruitmentJobs.appendChild(
      makeElement("div", "empty-list", "本页暂无进入重点池的机会；低优先级事实信号仍保留在下方次级区。"),
    );
  }
  [...tierOrder, "UNRANKED"].forEach((tier) => {
    const tierJobs = displayedJobs.filter((job) => jobTierBucket(job) === tier);
    if (!tierJobs.length) return;
    const group = makeElement("section", "recruitment-tier-group");
    const heading = makeElement("div", "recruitment-tier-heading");
    heading.append(
      makeElement("strong", `job-tier ${tier === "UNRANKED" ? "unranked" : tier.replace(".", "-")}`, tier === "UNRANKED" ? "未评分" : tier),
      makeElement("span", "", `本页 ${tierJobs.length} 个机会`),
    );
    group.appendChild(heading);
    tierJobs.forEach((job) => group.appendChild(createRecruitmentJobCard(job)));
    elements.recruitmentJobs.appendChild(group);
  });
  if (showBelowPriority) {
    const secondary = document.createElement("details");
    secondary.className = "job-tier-reason recruitment-tier-group";
    secondary.appendChild(
      makeElement("summary", "", `未进入重点池 · ${belowPriorityJobs.length} 个（低于 60 分 / 不建议投）`),
    );
    const body = makeElement("div", "job-tier-reason-body");
    body.appendChild(
      makeElement("strong", "", "这些岗位仍属于当前页的事实信号，仅降低视觉优先级；展开后可继续核对和访问官方入口。"),
    );
    belowPriorityJobs.forEach((job) => {
      const card = document.createElement("article");
      card.className = "recruitment-job-card";
      const finalScore = finiteRadarScore(job.job_score ?? job.match_score);
      const dates = futureRadarOpportunityDateCopy(job);
      const daysLeft = dates.verified ? recruitmentDaysLeft(job) : null;
      const deadline = `${dates.closing}${daysLeft == null ? "" : ` · ${daysLeft === 0 ? "今天截止" : `${daysLeft} 天后`}`}`;
      const origin = futureRadarOpportunitySource(job);
      const originalRating = futureRadarOriginalRating(job);
      const top = makeElement("div", "job-card-top");
      const labels = document.createElement("div");
      labels.append(
        makeElement("span", "job-company", job.company || "机会发布方"),
        makeElement("span", "job-type", job.employer_type || "重点雇主"),
        makeElement("span", `job-verification ${origin.tone}`, origin.label),
      );
      const rank = makeElement("div", "job-rank");
      rank.append(
        makeElement("span", "job-score", finalScore == null ? "低优先级" : `${finalScore} 分`),
        makeElement("span", "job-tier unranked", "未进入重点池"),
      );
      top.append(labels, rank);
      const bottom = makeElement("div", "job-card-bottom");
      const jobUrl = recruitmentJobUrl(job);
      if (/^https:\/\//.test(jobUrl)) {
        const officialLink = makeElement("a", "", dates.verified ? (job.application_url ? "进入官方申请页 ↗" : "打开原始公告 ↗") : "打开招聘线索 ↗");
        officialLink.href = jobUrl;
        officialLink.target = "_blank";
        officialLink.rel = "noreferrer";
        bottom.appendChild(officialLink);
      } else {
        bottom.appendChild(makeElement("span", "job-link-pending", "官方入口待核验"));
      }
      const ratingDetail = makeElement("details", "job-tier-reason");
      if (originalRating?.details.length) {
        ratingDetail.append(makeElement("summary", "", "查看来源原评"));
        const ratingBody = makeElement("div", "job-tier-reason-body");
        originalRating.details.forEach((line) => ratingBody.appendChild(makeElement("small", "", line)));
        ratingDetail.appendChild(ratingBody);
      }
      card.append(
        top,
        makeElement("h4", "", job.title || "机会信号"),
        makeElement("p", "job-meta", `${job.city || job.region || "地点待确认"} · ${job.industry || "行业待确认"} · ${deadline}`),
        makeElement("p", "job-requirements", (job.negative_reasons || [])[0] || "该岗位低于当前重点池门槛，可按需要继续核对。"),
        ...(originalRating ? [makeElement("p", "job-rating-provenance", originalRating.summary)] : []),
        ...(originalRating?.details.length ? [ratingDetail] : []),
        ...(job.id ? [createFutureRadarOpportunityDetail(job)] : []),
        bottom,
      );
      body.appendChild(card);
    });
    secondary.appendChild(body);
    elements.recruitmentJobs.appendChild(secondary);
  }
}

function createFutureRadarViewSelector() {
  const nav = makeElement("nav", "radar-opportunity-view-switch");
  nav.setAttribute("aria-label", "机会展示方式");
  [["companies", "按企业浏览"], ["jobs", "按岗位浏览"]].forEach(([view, label]) => {
    const button = makeElement("button", "", label);
    button.type = "button";
    button.dataset.opportunityView = view;
    const displayedView = state.futureRadar.jobsError ? state.futureRadar.jobsAppliedView : state.futureRadar.view;
    const selected = (displayedView || "jobs") === view;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
    button.addEventListener("click", () => selectFutureRadarView(view));
    nav.appendChild(button);
  });
  nav.appendChild(makeElement("span", "", "企业分组不合并岗位，也不代表企业统一 T 级"));
  return nav;
}

function selectFutureRadarView(view) {
  if (!["companies", "jobs"].includes(view)) return false;
  if ((state.futureRadar.view || "jobs") === view && !state.futureRadar.jobsError) {
    return state.futureRadar.jobsRequestPromise || false;
  }
  state.futureRadar.view = view;
  state.futureRadar.page = 1;
  state.futureRadar.pageSize = view === "companies" ? 20 : 50;
  return loadFutureRadarJobPage(1, true, { scroll: false });
}

function createFutureRadarCompanyCard(company) {
  const key = String(company.company_key);
  const entries = state.futureRadar.companyExpansions ||= new Map();
  const signature = JSON.stringify(company);
  let entry = entries.get(key);
  if (!entry) {
    entry = { open: false, loaded: false, loading: false, page: 1, pageSize: 50, jobs: [], requestId: 0 };
    entries.set(key, entry);
  } else if (entry.signature !== signature) {
    entry.controller?.abort();
    entry.loaded = false;
    entry.loading = false;
    entry.page = 1;
    entry.jobs = [];
  }
  entry.signature = signature;
  entry.company = company;
  const details = makeElement("details", "radar-company-card");
  details.dataset.companyKey = key;
  const summary = makeElement("summary", "radar-company-heading");
  const heading = makeElement("div", "radar-company-title");
  heading.append(
    makeElement("h4", "", company.company_name || "招聘单位待确认"),
    makeElement("small", "", company.grouping === "telecom_group" ? "集团 / 品牌展示分组 · 招聘单位逐岗保留"
      : company.grouping === "unknown" ? "单位未知 · 此条线索单独展示" : "同一企业的匹配机会"),
  );
  const count = makeElement("div", "radar-company-count");
  count.append(makeElement("strong", "", `${Number(company.opportunity_count || 0).toLocaleString("zh-CN")} 个机会`), makeElement("small", "", "展开匹配岗位 ▾"));
  summary.append(heading, count);
  const meta = makeElement("div", "radar-company-meta");
  const categoryNames = Object.keys(company.category_counts || {}).map(starfieldLabel);
  if (categoryNames.length) meta.appendChild(makeElement("span", "", categoryNames.join(" · ")));
  const cities = company.cities || [];
  meta.appendChild(makeElement("span", "", cities.length
    ? `${cities.join(" / ")}${company.city_count > cities.length ? ` 等 ${company.city_count} 个地点` : ""}` : "工作地点待确认"));
  meta.appendChild(makeElement("span", "", `官网确认 ${company.verified_count || 0} · ChatGPT 已筛选 ${company.source_screened_count || 0} · 其他线索 ${company.discovered_count || 0}${company.program_count ? ` · 含 ${company.program_count} 个招聘项目入口` : ""}`));
  const tiers = makeElement("div", "radar-company-tiers");
  tiers.setAttribute("aria-label", "匹配岗位的 T 级分布，不是企业评级");
  [...TIER_CODES, "UNRANKED", "BELOW_PRIORITY"].forEach((tier) => {
    const total = Number(company.tier_counts?.[tier] || 0);
    if (!total) return;
    tiers.appendChild(makeElement("span", `job-tier ${TIER_CODES.includes(tier) ? tier.replace(".", "-") : "unranked"}`,
      `${tier === "UNRANKED" ? "未评分" : tier === "BELOW_PRIORITY" ? "次级" : tier} · ${total}`));
  });
  heading.append(meta, tiers);
  const body = makeElement("div", "radar-company-jobs");
  entry.details = details;
  entry.body = body;
  details.append(summary, body);
  details.open = entry.open;
  const toggle = () => {
    if (entries.get(key) !== entry || entry.details !== details) return;
    entry.open = details.open;
    if (!entry.open) {
      entry.controller?.abort();
      entry.loading = false;
      return;
    }
    if (entry.loaded) return renderFutureRadarCompanyJobs(entry);
    return loadFutureRadarCompanyJobs(key, entry.page);
  };
  details.addEventListener("toggle", toggle);
  if (entry.open) {
    if (entry.loaded || entry.loading) renderFutureRadarCompanyJobs(entry);
    else loadFutureRadarCompanyJobs(key, entry.page);
  }
  return details;
}

function renderFutureRadarCompanyJobs(entry) {
  const body = entry.body;
  body.replaceChildren();
  body.setAttribute("aria-busy", String(entry.loading));
  if (state.futureRadar.jobsError) {
    body.setAttribute("aria-busy", "false");
    body.appendChild(makeElement("p", "radar-load-error", "主机会池本次读取失败，此处是上次成功的企业快照。请先重试主机会池，再展开当前筛选的岗位。"));
    const retry = makeElement("button", "job-watch-button", "重试主机会池");
    retry.type = "button";
    retry.addEventListener("click", () => retryFutureRadarOpportunities());
    body.appendChild(retry);
    return;
  }
  if (entry.loading) {
    body.appendChild(makeElement("p", "radar-loading", `正在读取该企业在当前筛选范围内的岗位… ${futureRadarOpportunityReadHint()}`));
    return;
  }
  if (entry.error) {
    body.appendChild(makeElement("p", "radar-load-error", entry.error));
    const retry = makeElement("button", "job-watch-button", "重试读取企业岗位");
    retry.type = "button";
    retry.addEventListener("click", () => retryFutureRadarOpportunities(() => loadFutureRadarCompanyJobs(entry.company.company_key, entry.page)));
    body.appendChild(retry);
    return;
  }
  const pages = Math.max(1, Math.ceil(entry.total / entry.pageSize));
  body.appendChild(makeElement("p", "job-tier-filter-result", `匹配范围内 ${entry.total} 个机会 · 本页 ${entry.jobs.length} 条 · 第 ${entry.page} / ${pages} 页`));
  body.appendChild(makeElement("p", "job-tier-legend", "以下招聘单位、T 级、日期、来源与详情均按具体岗位保留；分组名称不是用工主体或评级依据。"));
  if (!entry.jobs.length) body.appendChild(makeElement("p", "empty-list", "该企业在当前筛选范围内暂无机会，可刷新企业列表。"));
  entry.jobs.forEach((job) => body.appendChild(createRecruitmentJobCard(job)));
  if (pages > 1) {
    const pager = makeElement("nav", "radar-pagination");
    pager.setAttribute("aria-label", `${entry.company.company_name} 的岗位分页`);
    const previous = makeElement("button", "", "← 上一页岗位");
    const next = makeElement("button", "", "下一页岗位 →");
    previous.type = next.type = "button";
    previous.disabled = entry.page <= 1;
    next.disabled = entry.page >= pages;
    const go = (page) => {
      const promise = loadFutureRadarCompanyJobs(entry.company.company_key, page);
      body.scrollIntoView({ behavior: "smooth", block: "start" });
      return promise;
    };
    previous.addEventListener("click", () => go(entry.page - 1));
    next.addEventListener("click", () => go(entry.page + 1));
    pager.append(previous, makeElement("span", "", `第 ${entry.page} / ${pages} 页 · 每页 ${entry.pageSize} 条`), next);
    body.appendChild(pager);
  }
}

async function loadFutureRadarCompanyJobs(companyKey, page = 1) {
  const radar = state.futureRadar;
  const entry = radar.companyExpansions?.get(companyKey);
  if (!entry?.open) return false;
  if (radar.jobsError) {
    renderFutureRadarCompanyJobs(entry);
    return false;
  }
  if (!state.token || radar.view !== "companies" || radar.jobsLoading) return false;
  const parentQuery = radar.jobsAppliedQuery;
  const owner = radar.jobsRequestId;
  const query = buildFutureRadarCompanyJobsQuery({ parentQuery, companyKey, page, pageSize: entry.pageSize });
  if (entry.loading && entry.query === query) return entry.promise || false;
  entry.controller?.abort();
  const controller = new AbortController();
  const requestId = ++entry.requestId;
  entry.controller = controller;
  entry.query = query;
  entry.page = Math.max(1, Number(page) || 1);
  entry.loaded = false;
  entry.loading = true;
  entry.error = "";
  renderFutureRadarCompanyJobs(entry);
  const current = () => radar.companyExpansions?.get(companyKey) === entry
    && requestId === entry.requestId && !controller.signal.aborted && entry.open
    && radar.view === "companies" && !radar.jobsLoading
    && radar.jobsRequestId === owner && radar.jobsAppliedQuery === parentQuery;
  const promise = Promise.resolve().then(async () => {
    try {
      const payload = await api(`/future-radar/opportunities?${query}`, {
        timeoutMs: FUTURE_RADAR_OPPORTUNITY_READ_TIMEOUT_MS, signal: controller.signal,
      });
      if (!current()) return false;
      entry.jobs = radarCollection(payload, ["opportunities", "jobs"]);
      entry.total = radarNumber(payload, ["total_opportunities", "total"], entry.jobs.length);
      entry.page = radarNumber(payload, ["page"], entry.page);
      entry.pageSize = radarNumber(payload, ["page_size"], entry.pageSize);
      entry.loaded = true;
      entry.loading = false;
      renderFutureRadarCompanyJobs(entry);
      return true;
    } catch (error) {
      if (current()) {
        entry.loading = false;
        entry.error = futureRadarOpportunityErrorCopy(error, false);
        renderFutureRadarCompanyJobs(entry);
      }
      return false;
    } finally {
      if (requestId === entry.requestId) {
        entry.loading = false;
        entry.controller = null;
        entry.promise = null;
      }
    }
  });
  entry.promise = promise;
  return promise;
}

function createRecruitmentJobCard(job) {
  const card = document.createElement("article");
  card.className = "recruitment-job-card";
  const dateCopy = futureRadarOpportunityDateCopy(job);
  const daysLeft = dateCopy.verified ? recruitmentDaysLeft(job) : null;
  const deadline = `${dateCopy.closing}${daysLeft == null ? "" : ` · ${daysLeft === 0 ? "今天截止" : `${daysLeft} 天后`}`}`;
  const tierBucket = jobTierBucket(job);
  const tierCode = TIER_CODES.includes(tierBucket) ? tierBucket : null;
  const belowPriority = tierBucket === "BELOW_PRIORITY";
  const isRecruitmentProgram = job.listing_kind === "recruitment_program" || job.scoring_status === "unscored_program_listing";
  const originalRating = futureRadarOriginalRating(job);
  const appliedOriginalRating = originalRating?.applied && !isRecruitmentProgram;
  const finalScore = tierCode || belowPriority || appliedOriginalRating ? finiteRadarScore(job.job_score ?? job.match_score) : null;
  const verification = recruitmentVerification(job);
  const origin = futureRadarOpportunitySource(job);
  const top = makeElement("div", "job-card-top");
  const labels = document.createElement("div");
  labels.append(
    makeElement("span", "job-company", job.company || "机会发布方"),
    makeElement("span", "job-type", job.employer_type || "重点雇主"),
    makeElement("span", `job-verification ${origin.tone}`, origin.label),
  );
  if (TIER_CODES.includes(job.institution_tier_code)) {
    labels.appendChild(makeElement("span", "job-type", `机构基准 ${job.institution_tier_code}`));
  }
  if (isRecruitmentProgram) labels.appendChild(makeElement("span", "job-type", "招聘项目"));
  if (verification === "conflicted") labels.appendChild(makeElement("span", "job-verification warning", "信息有差异"));
  const rank = makeElement("div", "job-rank");
  if (tierCode) {
    rank.append(
      makeElement("span", "job-score", finalScore == null ? "已评分" : `${finalScore} 分`),
      makeElement("span", `job-tier ${tierCode.replace(".", "-")}`, tierCode),
    );
  } else if (belowPriority) {
    rank.append(makeElement("span", "job-score", finalScore == null ? "低优先级" : `${finalScore} 分`), makeElement("span", "job-tier unranked", "未进入重点池"));
  } else if (appliedOriginalRating && finalScore != null) {
    rank.append(makeElement("span", "job-score", `${finalScore} 分`), makeElement("span", "job-tier unranked", "原评未标 T 级"));
  } else {
    rank.appendChild(makeElement("span", "job-tier unranked", "未评分"));
  }
  top.append(labels, rank);
  const bottom = makeElement("div", "job-card-bottom");
  const jobUrl = recruitmentJobUrl(job);
  if (/^https:\/\//.test(jobUrl)) {
    const officialLink = makeElement("a", "", verification === "verified" ? (job.application_url ? "进入官方申请页 ↗" : "打开原始公告 ↗") : "打开招聘线索 ↗");
    officialLink.href = jobUrl;
    officialLink.target = "_blank";
    officialLink.rel = "noreferrer";
    bottom.appendChild(officialLink);
  } else {
    bottom.appendChild(makeElement("span", "job-link-pending", "官方入口待核验"));
  }
  const reason = document.createElement("details");
  reason.className = "job-tier-reason";
  reason.appendChild(makeElement("summary", "", originalRating ? "原始评级与系统评分参考" : tierCode ? "为什么是这个级别" : "评分状态与适配信息"));
  const reasonBody = makeElement("div", "job-tier-reason-body");
  const scoreGrid = makeElement("div", "job-fact-grid job-score-factor-grid");
  const rawScore = tierCode || belowPriority ? finiteRadarScore(job.raw_job_score) : null;
  const adjustment = tierCode || belowPriority ? finiteRadarScore(job.calibration_adjustment) : null;
  const factorScores = [
    [originalRating ? "当前 T 级" : "FINAL TIER", tierCode || (belowPriority ? "未进入重点池" : appliedOriginalRating ? "原评未标 T 级" : "未评分")],
    [originalRating ? "当前分数" : "FINAL SCORE", finalScore == null ? "—" : `${finalScore} / 100`],
    ...(originalRating ? [
      ["系统 T 级参考", job.system_tier_code || "未评分"],
      ["系统分数参考", finiteRadarScore(job.system_job_score)],
    ] : []),
    ["11D BASE SCORE", rawScore == null ? "—" : `${rawScore} / 100`],
    ["CALIBRATION", Number.isFinite(adjustment) ? `${adjustment > 0 ? "+" : ""}${adjustment}` : "—"],
    ["INSTITUTION TIER", job.institution_tier_code || "待核验"],
    ["INSTITUTION SCORE", finiteRadarScore(job.institution_score)],
    ["EMPLOYER SCORE", tierCode ? finiteRadarScore(job.employer_score) : null],
    ["ROLE SCORE", tierCode ? finiteRadarScore(job.role_score) : null],
    ["CAREER VALUE", tierCode ? finiteRadarScore(job.career_value_score) : null],
    ["JOB CONDITIONS", tierCode ? finiteRadarScore(job.job_condition_score) : null],
  ];
  factorScores.forEach(([label, value]) => {
    scoreGrid.appendChild(makeElement("span", "", `${label} · ${value == null ? "—" : value}`));
  });
  const dimensionLabels = {
    platform: "平台层级", job_quality: "岗位质量", background_utilization: "复合背景",
    career_fit: "职业方向", career_ceiling: "长期上限", mobility: "迁移能力",
    probability: "资格匹配", compensation: "薪酬福利", work_life_balance: "可持续性",
    city: "城市地域", further_education: "继续教育",
  };
  const dimensionGrid = makeElement("div", "job-fact-grid job-score-factor-grid");
  let dimensionCount = 0;
  Object.entries(dimensionLabels).forEach(([key, label]) => {
    const value = finiteRadarScore(job.dimension_scores?.[key]);
    if (value != null) {
      dimensionGrid.appendChild(makeElement("span", "", `${label} · ${value}`));
      dimensionCount += 1;
    }
  });
  const positiveList = makeElement("ul", "positive-reasons");
  (job.positive_reasons || []).slice(0, 3).forEach((item) => positiveList.appendChild(makeElement("li", "", item)));
  const negativeList = makeElement("ul", "negative-reasons");
  (job.negative_reasons || []).slice(0, 2).forEach((item) => negativeList.appendChild(makeElement("li", "", item)));
  const flags = (job.fit_tags || []).length
    ? `适配标签：${job.fit_tags.join(" · ")}`
    : "适配标签：等待更多官方岗位信息";
  const conciseFactors = tierCode ? recruitmentScoringFactors(job) : [];
  const factorList = makeElement("ul", "score-factor-reasons");
  conciseFactors.forEach((item) => factorList.appendChild(makeElement("li", "", item)));
  const organizationFactors = tierCode && job.organization_assessment
    ? formatOrganizationAssessment(job.organization_assessment) : [];
  const organizationList = makeElement("ul", "score-factor-reasons");
  organizationFactors.forEach((item) => organizationList.appendChild(makeElement("li", "", item)));
  reasonBody.append(
    ...(originalRating ? [
      makeElement("strong", "", originalRating.summary),
      ...originalRating.details.map((line) => makeElement("small", "", line)),
      makeElement("span", "", "原评与系统参考对照"),
    ] : []),
    scoreGrid,
    ...(dimensionCount ? [makeElement("span", "", appliedOriginalRating ? "系统模型：11 维原始分" : "11 维原始分"), dimensionGrid] : []),
    ...(job.calibration_reason && !appliedOriginalRating ? [makeElement("small", "", `校准说明：${job.calibration_reason}`)] : []),
    makeElement("strong", "", isRecruitmentProgram ? "这是招聘项目入口，具体岗位尚未拆分；不以公司等级代替岗位 T 级" : appliedOriginalRating ? "当前评级采用来源明确给出的岗位原评；以下维度与适配理由为系统计算参考" : tierCode || belowPriority ? "按现有公司与岗位信息应用统一 T 级规则；排序不等于官网确认" : "岗位信息不足，暂未生成 T 级；机会仍然在主池展示"),
    ...(organizationFactors.length ? [organizationList] : []),
    ...(conciseFactors.length ? [makeElement("span", "", "评分依据"), factorList] : []),
    makeElement("span", "", "主要加分"),
    positiveList,
    makeElement("span", "", "主要减分 / 待核对"),
    negativeList,
    makeElement("small", "", flags),
  );
  reason.appendChild(reasonBody);
  const programName = job.program_name || job.recruitment_program?.name || job.program?.name;
  const facts = makeElement("div", "job-fact-grid");
  facts.append(
    makeElement("span", "", `项目：${programName || "尚未归入招聘项目"}`),
    makeElement("span", "", `状态：${radarStatusCopy(job.status || "unknown")}`),
    makeElement("span", "", `首次发现：${formatRadarTime(job.first_seen_at, "待记录")}`),
    makeElement("span", "", `最近变化：${formatRadarTime(job.last_changed_at || job.updated_at || job.last_verified_at, "待记录")}`),
  );
  const provenance = makeElement("div", "job-provenance");
  provenance.append(
    makeElement("span", "", `DISCOVERED BY · ${sourceDisplayValue(job.discovered_by || job.discovery_sources || job.source, "公开信号")}`),
    makeElement("span", "", verification === "verified" ? `VERIFIED BY · ${sourceDisplayValue(job.verified_by || job.verification_sources, "官方来源")}` : origin.description),
  );
  card.append(
    top,
    makeElement("h4", "", job.title || "机会信号"),
    makeElement("p", "job-meta", `${job.city || job.region || "地点待确认"} · ${job.industry || "行业待确认"} · ${deadline}`),
    makeElement("p", "job-requirements", job.requirements || "请打开官方公告核对申请条件。"),
    ...(originalRating ? [makeElement("p", "job-rating-provenance", originalRating.summary)] : []),
    facts,
    provenance,
    ...(job.id ? [createFutureRadarOpportunityDetail(job)] : []),
    reason,
    bottom,
  );
  const watchButton = makeElement("button", "job-watch-button", "跟踪此公告变化");
  watchButton.type = "button";
  watchButton.disabled = !/^https:\/\//.test(jobUrl);
  if (watchButton.disabled) watchButton.title = "等待官方公开链接核验后可建立监控";
  watchButton.addEventListener("click", () => addRecruitmentWatchFromJob({ ...job, url: jobUrl }, watchButton));
  bottom.appendChild(watchButton);
  if (job.id) {
    bottom.appendChild(personalRadar.saveButton(job));
    top.appendChild(personalRadar.applicationControl(job));
  }
  return card;
}

async function addRecruitmentWatchFromJob(job, button) {
  button.disabled = true;
  button.textContent = "正在建立基线…";
  elements.recruitmentError.textContent = "";
  try {
    const createdWatch = await api("/recruitment/watches", {
      method: "POST",
      timeoutMs: 12000,
      body: JSON.stringify({
        name: `${job.company} · ${job.title}`.slice(0, 80),
        url: job.url,
        keywords: [job.company, job.title].filter(Boolean).slice(0, 12),
      }),
    });
    await refreshRecruitment();
    showToast(
      createdWatch.last_status === "error"
        ? "已加入动态雷达；官网暂时无法建立基线，可稍后重试。"
        : "已开始追踪这条原始公告；页面变化会在首页待核对区提示。",
      5000,
    );
  } catch (error) {
    elements.recruitmentError.textContent = translateError(error.message);
    button.disabled = false;
    button.textContent = "跟踪此公告变化";
  }
}

async function refreshRecruitment() {
  if (!state.token) return null;
  const sessionToken = state.token;
  void loadRecruitmentMonitors();
  void loadRecruitmentWatches();
  // Start the paginated, authoritative pool immediately. The old unbounded
  // legacy read scored a second full inventory before this request began.
  const snapshot = loadFutureRadarSnapshot();
  const profile = api("/recruitment/profile").then((payload) => {
    if (sessionToken !== state.token) return;
    state.recruitmentProfile = payload;
    renderRecruitmentProfile(payload);
  }).catch((error) => {
    if (sessionToken === state.token) elements.recruitmentError.textContent = translateError(error.message);
  });
  // Keep bridge/watch compatibility metadata without listing or scoring its
  // jobs. Neither this summary nor the profile blocks the pool's own paint.
  const summary = api("/recruitment/jobs?summary_only=true").then((payload) => {
    if (sessionToken !== state.token) return null;
    renderRecruitmentSyncStatus(chatgptSyncFromJobs(payload));
    return payload;
  }).catch(() => {
    if (sessionToken === state.token) renderRecruitmentSyncStatus(state.recruitmentSyncStatus);
    return null;
  });
  const [opportunitiesReadable, , compatibilityData] = await Promise.all([snapshot, profile, summary]);
  if (sessionToken !== state.token) return null;
  if (!opportunitiesReadable && state.futureRadar.jobsUnavailable) {
    // Only an absent/unsupported Radar endpoint enables legacy compatibility.
    // A slow or failed main pool must not launch another whole-pool scorer or
    // silently replace its filtered counts with the legacy inventory.
    try {
      const data = await api("/recruitment/jobs");
      if (sessionToken !== state.token) return null;
      state.recruitmentJobs = data.jobs || [];
      renderRecruitmentJobs(state.recruitmentJobs);
      renderRecruitmentDeadlineAlerts(filterRecruitmentByStarfield(futureRadarDisplayJobs()));
      renderHomeRecruitmentAlerts(state.recruitmentJobs, state.recruitmentWatches);
      renderRecruitmentSyncStatus(chatgptSyncFromJobs(data));
    } catch (error) {
      if (sessionToken === state.token) elements.recruitmentError.textContent = translateError(error.message);
    }
  }
  renderFutureRadarOpportunityStatus();
  return opportunitiesReadable ? compatibilityData : null;
}

async function refreshRecruitmentSource() {
  const idleLabel = RECRUITMENT_REFRESH_LABEL;
  elements.recruitmentRefresh.disabled = true;
  elements.recruitmentRefresh.classList.add("is-syncing");
  elements.recruitmentRefresh.setAttribute("aria-busy", "true");
  elements.recruitmentRefresh.textContent = "候选源同步中…";
  elements.recruitmentError.textContent = "";
  setRecruitmentStatus("正在同步已有候选来源与官网哨站；如需发现新入口，可按需启动 Deep Scan…");
  setFutureRadarActionStatus("正在同步已有候选来源和官网哨站；本次不主动运行 Deep Discovery…", "running");
  try {
    const results = await Promise.allSettled([
      api("/recruitment/refresh", { method: "POST", timeoutMs: 90000 }),
      api("/recruitment/watches/refresh", { method: "POST", timeoutMs: 90000 }),
    ]);
    if (results.every((result) => result.status === "rejected")) throw results[0].reason;
    // At least one explicit synchronization request reached the service, so
    // let its follow-up reads recover both the metadata and opportunity lanes.
    resumeFutureRadarReadGates();
    const refreshedData = await refreshRecruitment();
    const jobsOk = results[0].status === "fulfilled";
    const watchesOk = results[1].status === "fulfilled";
    const sourceResult = jobsOk ? results[0].value : null;
    const sourceCopy = sourceResult
      ? sourceResult.cached
        ? "公开源：沿用 60 秒内的缓存结果"
        : `公开源：返回 ${Number(sourceResult.count || 0).toLocaleString()} 条候选（非新增数）`
      : "公开源：本次未完成";
    const projectionStatus = sourceResult?.opportunity_pool_projection?.status;
    const poolProjectionCopy = projectionStatus === "updated"
      ? "统一机会池：已同步"
      : projectionStatus === "partial"
        ? "统一机会池：已同步可用来源，其余来源稍后自动补齐"
        : projectionStatus === "deferred"
          ? "统一机会池：后台扫描占用中，现有数据已保留并将在下一轮补齐"
          : "统一机会池：等待下一轮 Quick Scan 投影";
    const webSearchCopy = "Deep Discovery：本次未请求；可使用 Deep Scan 按需启动";
    const watchResult = watchesOk ? results[1].value : null;
    const checkedWatches = Number(watchResult?.checked ?? watchResult?.count ?? watchResult?.refreshed);
    const watchCopy = watchesOk
      ? (Number.isFinite(checkedWatches) ? `官网哨站：本次核对 ${checkedWatches.toLocaleString("zh-CN")} 个` : "官网哨站：本次已刷新")
      : "官网哨站：本次未完成";
    const bridgeCopy = refreshedData
      ? "已读取受控桥当前状态，未将历史 AI 结果计作本轮"
      : "受控桥状态本次未能重新读取，未将历史 AI 结果计作本轮";
    const refreshCopy = `${sourceCopy}；${poolProjectionCopy}；${watchCopy}；${webSearchCopy}。${bridgeCopy}。`;
    const partial = results.some((result) => result.status === "rejected")
      || !refreshedData || ["partial", "deferred"].includes(projectionStatus);
    setFutureRadarActionStatus(refreshCopy, partial ? "warning" : "healthy");
    showToast(refreshCopy, 7000);
  } catch (error) {
    const copy = `公开源或官网哨站同步未完成：${translateError(error.message)}`;
    elements.recruitmentError.textContent = copy;
    setRecruitmentStatus("公开来源同步未完成；当前列表保持不变");
    setFutureRadarActionStatus(`${copy} 当前岗位池没有被清空。`, "error");
    showToast("公开源或官网哨站同步未完成；当前岗位列表没有被清空，请稍后重试。", 5500);
  } finally {
    elements.recruitmentRefresh.disabled = false;
    elements.recruitmentRefresh.classList.remove("is-syncing");
    elements.recruitmentRefresh.removeAttribute("aria-busy");
    elements.recruitmentRefresh.textContent = idleLabel;
  }
}

async function openRecruitment() {
  updateProductSwitchers("recruitment");
  elements.recruitmentError.textContent = "";
  if (!elements.recruitmentDialog.open) {
    elements.recruitmentDialog.showModal();
    playSceneEntry(elements.recruitmentDialog);
  }
  personalRadar.start();
  await refreshRecruitment();
  startFutureRadarPolling();
}

let recruitmentAutoFilterTimer = null;
const futureRadarProfileReload = createCoalescedRadarReload({
  isBusy: () => state.futureRadar.loading,
  defer: (task) => window.setTimeout(task, 120),
  reload: () => {
    state.futureRadar.page = 1;
    renderFutureRadarPagination();
    return loadFutureRadarJobPage(1, true, { scroll: false });
  },
  onError: (error) => setFutureRadarLoading(false, translateError(error?.message || String(error))),
});

async function saveRecruitment(event, { silent = false } = {}) {
  event?.preventDefault?.();
  window.clearTimeout(recruitmentAutoFilterTimer);
  const saveButton = elements.recruitmentSave;
  const saveLabel = saveButton?.querySelector("span");
  if (saveButton && !silent) saveButton.disabled = true;
  if (saveLabel && !silent) saveLabel.textContent = "保存中…";
  elements.recruitmentError.textContent = "";
  setRecruitmentStatus("正在保存筛选…");
  const employerTypes = [...document.querySelectorAll(".recruitment-checks input:checked")].map((input) => input.value);
  try {
    const profile = await api("/recruitment/profile", {
      method: "PUT",
      body: JSON.stringify({
        desired_roles: splitRecruitmentValues(elements.recruitmentRoles.value),
        industries: splitRecruitmentValues(elements.recruitmentIndustries.value),
        locations: splitRecruitmentValues(elements.recruitmentLocations.value),
        employer_types: employerTypes,
      }),
    });
    state.recruitmentProfile = profile;

    // Saving a preference is a small, durable operation.  It must not be
    // reported as failed merely because rendering a large opportunity pool is
    // slower than an arbitrary frontend timer (the old code used 12 seconds).
    // Reloading the pool is deliberately a separate best-effort read below.
    setRecruitmentStatus("筛选已保存，正在加载匹配机会…");
    futureRadarProfileReload.request();
    try {
      // Pool reads can legitimately take longer on a waking Render instance
      // or while Supabase is returning a large saved pool.  api() still owns
      // the abort controller and the backend remains the source of truth.
      const data = await api("/recruitment/jobs", { timeoutMs: 45000 });
      state.recruitmentJobs = data.jobs || [];
      const displayJobs = futureRadarDisplayJobs(state.recruitmentJobs);
      renderRecruitmentJobs(displayJobs);
      renderRecruitmentDeadlineAlerts(filterRecruitmentByStarfield(displayJobs));
      renderHomeRecruitmentAlerts(state.recruitmentJobs, state.recruitmentWatches);
      renderFutureRadarOpportunityStatus();
      if (!silent) showToast("筛选已保存，匹配机会已更新。扫描范围不变。", 3500);
    } catch (error) {
      // Do not roll back, or falsely describe, the successfully persisted
      // profile.  The next normal Radar refresh will retry this read.
      const detail = translateError(error?.message || String(error));
      elements.recruitmentError.textContent = `筛选已保存；机会池暂时未加载：${detail}`;
      setRecruitmentStatus("筛选已保存；机会池正在等待下一次刷新。");
      renderFutureRadarOpportunityStatus();
      if (!silent) showToast("筛选已保存；机会池加载较慢，可稍后点“刷新机会”。", 5000);
    }
  } catch (error) {
    elements.recruitmentError.textContent = translateError(error.message);
    renderFutureRadarOpportunityStatus();
  } finally {
    if (saveButton && !silent) saveButton.disabled = false;
    if (saveLabel && !silent) saveLabel.textContent = "保存筛选";
  }
}

function scheduleRecruitmentAutoFilter() {
  window.clearTimeout(recruitmentAutoFilterTimer);
  recruitmentAutoFilterTimer = window.setTimeout(() => {
    saveRecruitment(null, { silent: true });
  }, 220);
}

function parseSseBlock(block) {
  let event = "message";
  const data = [];
  block.split("\n").forEach((line) => {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  });
  return { event, data: data.length ? JSON.parse(data.join("\n")) : {} };
}

async function sendMessage(event) {
  event.preventDefault();
  const message = elements.messageInput.value.trim();
  if (!message || state.sending) return;
  if (!navigator.onLine) {
    showToast("当前处于离线状态，恢复网络后再试。", 5000);
    return;
  }
  state.sending = true;
  elements.sendButton.disabled = true;
  elements.messageInput.value = "";
  resizeComposer();
  appendMessage("user", message);
  const pending = appendMessage("assistant", "", true);
  const sources = [];
  const tools = [];
  let receivedText = false;

  try {
    const response = await fetch(API_BASE + "/chat/stream", {
      method: "POST",
      headers: { Authorization: `Bearer ${state.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ message, session_id: state.sessionId, workspace: state.workspace }),
    });
    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      try { detail = (await response.json()).detail || detail; } catch (_) {}
      throw new Error(detail);
    }
    if (!response.body) throw new Error("当前环境不支持流式读取。");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done }).replace(/\r\n/g, "\n");
      let boundary;
      while ((boundary = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (!block.trim()) continue;
        const packet = parseSseBlock(block);
        if (packet.event === "meta") {
          state.sessionId = packet.data.session_id;
          sources.push(...(packet.data.sources || []));
          updateEvidence(sources, tools);
        } else if (packet.event === "token") {
          if (!receivedText) {
            pending.body.classList.remove("typing");
            receivedText = true;
          }
          pending.text += packet.data.content;
          pending.body.innerHTML = safeMarkdown(pending.text);
          elements.chatWindow.scrollTop = elements.chatWindow.scrollHeight;
        } else if (packet.event === "tool") {
          tools.push(packet.data.name);
          updateEvidence(sources, tools);
        } else if (packet.event === "done") {
          tools.push(...(packet.data.tools_used || []));
        } else if (packet.event === "error") {
          throw new Error(packet.data.detail || "流式请求失败");
        }
      }
      if (done) break;
    }
    pending.body.classList.remove("typing");
    if (!pending.text) pending.body.textContent = "模型没有返回文本。";
    appendTags(sources, tools);
    updateEvidence(sources, tools);
    await loadSessions();
    const active = state.sessions.find((item) => item.id === state.sessionId);
    if (active) elements.conversationTitle.textContent = active.title;
    await haptic();
  } catch (error) {
    pending.body.classList.remove("typing");
    pending.body.textContent = `请求失败：${translateError(error.message)}`;
  } finally {
    state.sending = false;
    elements.sendButton.disabled = false;
    if (window.innerWidth > 820) elements.messageInput.focus();
  }
}

function resizeComposer() {
  elements.messageInput.style.height = "auto";
  elements.messageInput.style.height = `${Math.min(elements.messageInput.scrollHeight, 150)}px`;
}

function openPanel(panel) {
  closePanels();
  panel.classList.add("open");
  elements.panelBackdrop.classList.remove("hidden");
}

function closePanels() {
  elements.conversationPanel.classList.remove("open");
  elements.knowledgePanel.classList.remove("open");
  elements.panelBackdrop.classList.add("hidden");
}

function openSettings() {
  closePanels();
  elements.deleteAccountForm.classList.add("hidden");
  elements.deletePassword.value = "";
  elements.deleteConfirmation.value = "";
  elements.deleteError.textContent = "";
  elements.settingsDialog.showModal();
}

async function deleteAccount() {
  elements.deleteError.textContent = "";
  if (!elements.deletePassword.value || elements.deleteConfirmation.value !== "DELETE") {
    elements.deleteError.textContent = "请输入当前密码，并输入 DELETE 确认。";
    return;
  }
  if (!window.confirm("最后确认：永久删除账号和全部数据？此操作无法恢复。")) return;
  try {
    await api("/auth/account", {
      method: "DELETE",
      body: JSON.stringify({ password: elements.deletePassword.value, confirmation: elements.deleteConfirmation.value }),
    });
    await logout(false);
    showToast("账号、对话与文档已永久删除", 5000);
  } catch (error) { elements.deleteError.textContent = translateError(error.message); }
}

async function acceptPrivacyConsent() {
  try {
    state.user = await api("/auth/privacy-consent", { method: "POST", body: JSON.stringify({ accepted: true }) });
    elements.consentDialog.close();
    showToast("隐私选择已记录，你可以开始使用。", 4500);
    window.setTimeout(openWorldMap, 120);
  } catch (error) { showToast(translateError(error.message), 5000); }
}

function updateNetwork() {
  const online = navigator.onLine;
  elements.networkStatus.classList.toggle("offline", !online);
  elements.networkStatus.querySelector("b").textContent = online ? "在线" : "离线";
}

let adminUsageToken = "";
let adminUsageTimer = null;
let adminUsageLoading = false;
let usageGeneration = 0;

async function cancelDeviceAccess() {
  try {
    await ownerDevice.revoke();
    return true;
  } catch {
    showToast("服务器尚未确认取消信任。请联网重试，离开设备前请清除此站点的 Cookie。", 10000);
    return false;
  }
}

function retryDeviceRevocation() {
  if (ownerDevice.hint() === "revoking") void cancelDeviceAccess();
}

async function resumeOwner(binding = false) {
  const generation = usageGeneration;
  const previousToken = state.token;
  const data = await ownerDevice.resume();
  if (!data || generation !== usageGeneration || state.token !== previousToken) return false;
  if (state.user && String(state.user.id) !== String(data.user.id)) {
    throw new Error("当前账号和受信任的账号不一致。");
  }
  // Never replace an ordinary login opened in another tab while we were waiting.
  if ((await storage.get(STORAGE_KEYS.token) || null) !== previousToken) return false;
  if (binding) await storage.remove(STORAGE_KEYS.token);
  if (generation !== usageGeneration || ownerDevice.hint() !== "trusted") return false;
  // Device sessions stay in memory. Reloads obtain a fresh session via HttpOnly cookie.
  state.token = data.access_token;
  state.user = data.user;
  state.ownerUsage = true;
  elements.adminUsageLauncher.classList.remove("hidden");
  return true;
}

function metricAt(source, paths, fallback = 0) {
  for (const path of paths) {
    const value = path.split(".").reduce((current, key) => current?.[key], source);
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return fallback;
}

function formatUsageNumber(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return String(value ?? 0);
  return new Intl.NumberFormat("zh-CN", { notation: numeric >= 100000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(numeric);
}

function renderAdminUsage(data) {
  const cards = [
    ["账号总数", ["totals.users", "totals.total_users", "total_users", "users"]],
    ["当前活跃 · 15m", ["live.active_users", "live.users"]],
    ["24h 活跃", ["totals.active_users_24h", "recent.active_users_24h", "active_users_24h"]],
    ["会话总数", ["totals.sessions", "totals.total_sessions", "total_sessions", "sessions"]],
    ["消息总数", ["totals.messages", "totals.total_messages", "total_messages", "messages"]],
    ["文档总数", ["totals.documents", "totals.total_documents", "total_documents", "documents"]],
    ["API 请求 · 15m", ["live.api_requests", "live.requests"]],
    ["24h 已记录调用", ["recent.ai_requests_24h", "totals.ai_requests_24h", "ai_requests_24h"]],
    ["已记录输入 Token", ["totals.input_tokens", "totals.prompt_tokens", "input_tokens", "prompt_tokens"]],
    ["已记录输出 Token", ["totals.output_tokens", "totals.completion_tokens", "output_tokens", "completion_tokens"]],
    ["API 错误", ["totals.api_errors", "errors.api_errors"]],
    ["服务端错误", ["totals.server_errors", "errors.server_errors"]],
  ];
  elements.adminUsageCards.replaceChildren();
  cards.forEach(([label, paths]) => {
    const article = document.createElement("article");
    const small = document.createElement("small");
    const strong = document.createElement("strong");
    small.textContent = label;
    strong.textContent = formatUsageNumber(metricAt(data, paths));
    article.append(small, strong);
    elements.adminUsageCards.appendChild(article);
  });

  const series = data.series || data.daily || data.trend || [];
  elements.adminUsageSeries.replaceChildren();
  if (!Array.isArray(series) || !series.length) {
    const empty = document.createElement("p");
    empty.textContent = "暂无趋势数据；汇总计数仍会每 10 秒更新。";
    elements.adminUsageSeries.appendChild(empty);
  } else {
    series.slice(-14).reverse().forEach((point) => {
      const row = document.createElement("div");
      const date = document.createElement("time");
      const active = document.createElement("span");
      const messages = document.createElement("span");
      const requests = document.createElement("span");
      const tokens = document.createElement("span");
      date.textContent = point.date || point.day || point.period || "—";
      active.textContent = `活跃 ${formatUsageNumber(point.active_users ?? point.active ?? 0)}`;
      messages.textContent = `消息 ${formatUsageNumber(point.messages ?? 0)}`;
      requests.textContent = `调用 ${formatUsageNumber(point.ai_requests ?? point.requests ?? 0)}`;
      tokens.textContent = `Token ${formatUsageNumber(point.tokens ?? ((point.input_tokens || 0) + (point.output_tokens || 0)))}`;
      row.append(date, active, messages, requests, tokens);
      elements.adminUsageSeries.appendChild(row);
    });
  }

  const generatedAt = data.generated_at || data.updated_at || new Date().toISOString();
  const parsed = new Date(generatedAt);
  elements.adminUsageUpdated.textContent = Number.isNaN(parsed.getTime()) ? `更新于 ${generatedAt}` : `更新于 ${parsed.toLocaleString("zh-CN")}`;
}

async function refreshAdminUsage() {
  if ((!adminUsageToken && !state.ownerUsage) || adminUsageLoading) return false;
  const generation = usageGeneration;
  adminUsageLoading = true;
  elements.adminUsageStatus.textContent = "正在同步汇总数据…";
  elements.adminUsageError.textContent = "";
  elements.adminUsageRefresh.disabled = true;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 12000);
  try {
    const response = state.ownerUsage
      ? await ownerDevice.usage(state.token, controller.signal)
      : await fetch(`${API_BASE}/admin/usage`, {
          headers: { "X-Admin-Token": adminUsageToken },
          redirect: "error", cache: "no-store", signal: controller.signal,
        });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw new Error("管理员 Token 不正确或已失效。");
      throw new Error(`使用数据暂时不可用（HTTP ${response.status}）。`);
    }
    const data = await response.json();
    if (generation !== usageGeneration) return false;
    renderAdminUsage(data);
    elements.adminUsageStatus.textContent = state.ownerUsage ? "已信任此浏览器 · 每 10 秒刷新" : "实时连接 · 每 10 秒自动刷新";
    return true;
  } catch (error) {
    if (generation !== usageGeneration) return false;
    if (state.ownerUsage && [401, 403].includes(error.status)) {
      await logout(false);
      elements.authError.textContent = "此浏览器的信任已失效，请重新登录。";
      return false;
    }
    elements.adminUsageStatus.textContent = "连接中断";
    elements.adminUsageError.textContent = error.name === "AbortError" ? "同步超时，请稍后重试。" : error.message;
    return false;
  } finally {
    window.clearTimeout(timeout);
    adminUsageLoading = false;
    elements.adminUsageRefresh.disabled = false;
  }
}

function stopAdminUsagePolling() {
  window.clearInterval(adminUsageTimer);
  adminUsageTimer = null;
}

function startAdminUsagePolling(refreshNow = true) {
  stopAdminUsagePolling();
  if (!adminUsageToken && !state.ownerUsage) return;
  if (refreshNow) refreshAdminUsage();
  adminUsageTimer = window.setInterval(() => {
    if (!document.hidden && elements.adminUsageDialog.open) refreshAdminUsage();
  }, 10000);
}

function lockAdminUsage() {
  if (state.ownerUsage) return logout();
  clearUsagePanel();
}

function clearUsagePanel() {
  usageGeneration++;
  stopAdminUsagePolling();
  elements.trustDevice.checked = false;
  adminUsageToken = "";
  elements.adminUsageToken.value = "";
  elements.adminUsageContent.classList.add("hidden");
  elements.adminUsageAuth.classList.remove("hidden");
  elements.adminUsageCards.replaceChildren();
  elements.adminUsageSeries.replaceChildren();
  elements.adminUsageError.textContent = "";
  elements.adminUsageStatus.textContent = "每 10 秒自动刷新";
}

function openAdminUsage() {
  if (!elements.adminUsageDialog.open) elements.adminUsageDialog.showModal();
  elements.deviceOption.classList.toggle("hidden", !ownerDevice.enabled || !state.user);
  elements.deviceSignin.classList.toggle("hidden", !ownerDevice.enabled || Boolean(state.user));
  elements.adminUsageLock.textContent = state.ownerUsage ? "锁定并退出" : "锁定";
  if (adminUsageToken || state.ownerUsage) {
    elements.adminUsageAuth.classList.add("hidden");
    elements.adminUsageContent.classList.remove("hidden");
    startAdminUsagePolling();
  } else {
    window.setTimeout(() => elements.adminUsageToken.focus(), 80);
  }
}

function openRegistrationFromLink() {
  setAuthMode("register");
  window.setTimeout(() => {
    document.querySelector(".auth-card")?.scrollIntoView({
      behavior: "auto",
      block: "center",
    });
  }, 120);
}

elements.authForm.addEventListener("submit", authenticate);
productDomains = initProductDomains({ api, toast: showToast });
financeTools = initFinanceTools(api);
document.querySelectorAll("[data-product-map-open]").forEach((button) => {
  button.addEventListener("click", () => {
    button.closest("dialog")?.close();
    openWorldMap();
  });
});
elements.authSwitch.addEventListener("click", () => setAuthMode(state.authMode === "login" ? "register" : "login"));
elements.authModeLogin.addEventListener("click", () => setAuthMode("login"));
elements.authModeRegister.addEventListener("click", () => setAuthMode("register"));
$("new-chat").addEventListener("click", newConversation);
$("brand-home").addEventListener("click", (event) => { event.preventDefault(); openWorldMap(); });
$("world-map-open").addEventListener("click", openWorldMap);
$("mobile-world-map-open").addEventListener("click", openWorldMap);
$("world-map-close").addEventListener("click", () => elements.worldMapDialog.close());
elements.documentInput.addEventListener("change", uploadDocument);
elements.chatForm.addEventListener("submit", sendMessage);
elements.messageInput.addEventListener("input", resizeComposer);
elements.messageInput.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    elements.chatForm.requestSubmit();
  }
});
$("composer-upload").addEventListener("click", () => elements.documentInput.click());
$("studio-open").addEventListener("click", openStudio);
const wechatTitleRadar = initWechatTitleRadar({
  root: $("future-radar-wechat-titles"), api, make: makeElement, formatTime: formatRadarTime,
  errorCopy: error => translateError(error.message),
});
const bridgeDetails = initBridgeDetails({
  root: $("future-radar-bridge-details"), api, make: makeElement, formatTime: formatRadarTime,
  getSyncStatus: () => state.recruitmentSyncStatus,
  errorCopy: error => translateError(error.message),
  onManualRead: resumeFutureRadarReadGates,
  onAdded: () => loadFutureRadarJobPage(1, true, { scroll: false }),
});
const personalRadar = initRadarPersonal({
  api, session: () => state.token, host: elements.recruitmentDialog,
  makeCard: createRecruitmentJobCard, toast: showToast,
  onManualRead: () => radarOpportunityPollingGate.resume({ allowImmediate: true }),
  onApplicationChange: (_id, status) => {
    const page = status === "skipped" || state.futureRadar.filters.application_status ? 1 : state.futureRadar.page;
    loadFutureRadarJobPage(page, true, { scroll: false });
  },
});
$("recruitment-open").addEventListener("click", openRecruitment);
$("music-open").addEventListener("click", openMusicDimension);
$("mobile-music-open").addEventListener("click", openMusicDimension);
$("resonance-open").addEventListener("click", () => openConcept(elements.resonanceDialog));
$("trace-open").addEventListener("click", () => openConcept(elements.traceDialog));
$("mobile-recruitment-open").addEventListener("click", openRecruitment);
$("mobile-trace-open").addEventListener("click", () => openConcept(elements.traceDialog));
$("mobile-resonance-open").addEventListener("click", () => openConcept(elements.resonanceDialog));
$("home-alert-open").addEventListener("click", openRecruitment);
$("recruitment-close").addEventListener("click", () => {
  stopFutureRadarPolling();
  elements.recruitmentDialog.close();
});
elements.recruitmentDialog.addEventListener("close", stopFutureRadarPolling);
elements.futureRadarRun.addEventListener("click", () => runFutureRadarNow("quick"));
elements.futureRadarDeepRun.addEventListener("click", () => runFutureRadarNow("deep"));
elements.futureRadarPagePrev.addEventListener("click", () => loadFutureRadarJobPage(state.futureRadar.page - 1));
elements.futureRadarPageNext.addEventListener("click", () => loadFutureRadarJobPage(state.futureRadar.page + 1));
elements.futureRadarOpportunityRefresh.addEventListener("click", () => {
  retryFutureRadarOpportunities();
});
elements.futureRadarReturnToPool?.addEventListener("click", resetFutureRadarFilters);
elements.futureRadarFilterForm.addEventListener("submit", (event) => {
  event.preventDefault();
  readFutureRadarFilters();
  state.recruitmentTierFilter = state.futureRadar.filters.application_status === "applied" ? "ALL" : "BALANCED";
  state.futureRadar.page = 1;
  loadFutureRadarJobPage(1, true);
});
elements.futureRadarFilterReset.addEventListener("click", resetFutureRadarFilters);
document.querySelectorAll("[data-radar-tab]").forEach((button) => {
  button.addEventListener("click", () => {
    if (button.dataset.radarTab === "jobs") return resetFutureRadarFilters();
    activateFutureRadarTab(button.dataset.radarTab);
    if (button.dataset.radarTab === "sources") {
      state.futureRadar.sourceHealthFilter = "all";
      renderFutureRadarSources();
    }
    if (button.dataset.radarTab === "wechat") wechatTitleRadar.open();
    if (button.dataset.radarTab === "bridge") bridgeDetails.open();
    if (button.dataset.radarTab === "saved") personalRadar.renderSaved();
    if (button.dataset.radarTab === "applied") personalRadar.showApplied();
    if (button.dataset.radarTab === "graph") loadFutureRadarGraph();
    if (button.dataset.radarTab === "timeseries") loadFutureRadarTimeseries();
  });
});
$("future-radar-graph-refresh")?.addEventListener("click", loadFutureRadarGraph);
document.querySelector(".radar-graph-detail")?.addEventListener("toggle", (event) => {
  if (event.currentTarget.open) {
    if (state.token && !$("future-radar-graph-view")?.querySelector("svg")) loadFutureRadarGraph();
    event.currentTarget.querySelector("summary")?.scrollIntoView({ behavior: "auto", block: "nearest" });
  }
});
$("future-radar-timeseries-refresh")?.addEventListener("click", loadFutureRadarTimeseries);
elements.futureRadarLiveState?.addEventListener("click", () => {
  state.futureRadar.sourceHealthFilter = elements.futureRadarLiveState.dataset.sourceFilter || "all";
  activateFutureRadarTab("sources");
  renderFutureRadarSources();
  document.querySelector('[data-radar-panel="sources"]')?.scrollIntoView({ behavior: "smooth", block: "start" });
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopFutureRadarPolling();
    return;
  }
  if (elements.recruitmentDialog.open) {
    pollFutureRadarEvents();
    startFutureRadarPolling();
  }
});
elements.recruitmentRefresh.addEventListener("click", refreshRecruitmentSource);
elements.recruitmentForm.addEventListener("submit", saveRecruitment);
document.querySelectorAll(".recruitment-checks input").forEach((input) => {
  input.addEventListener("change", () => {
    state.recruitmentTierFilter = "BALANCED";
    renderRecruitmentJobs(state.recruitmentJobs);
    renderFutureRadarOpportunityOverview();
    renderRecruitmentDeadlineAlerts(filterRecruitmentByStarfield(state.recruitmentJobs));
    const selected = selectedRecruitmentStarfields();
    setRecruitmentStatus(selected.length ? `已选择：${selected.map(starfieldLabel).join(" · ")}；正在筛选已有机会…` : "已选择全部信号星域；正在读取已有机会…");
    scheduleRecruitmentAutoFilter();
  });
});
[elements.recruitmentRoles, elements.recruitmentIndustries, elements.recruitmentLocations].forEach((input) => {
  input.addEventListener("change", scheduleRecruitmentAutoFilter);
});
elements.recruitmentWatchForm.addEventListener("submit", addRecruitmentWatch);
renderFutureRadarDashboard({});
renderFutureRadarOpportunityOverview();
renderFutureRadarPrograms([]);
renderFutureRadarEvents([]);
renderFutureRadarSources([]);
renderFutureRadarRuns([]);
renderFutureRadarPagination();
activateFutureRadarTab(state.futureRadar.activeTab);
$("studio-open-secondary").addEventListener("click", openStudio);
$("mobile-studio-open").addEventListener("click", openStudio);
$("mobile-more-open").addEventListener("click", openWorldMap);
$("studio-close").addEventListener("click", () => elements.studioDialog.close());
elements.spaceForm.addEventListener("submit", createSpace);
elements.runnerSend.addEventListener("click", runActiveSpace);
elements.runnerInput.addEventListener("input", scheduleSpacePreflight);
document.querySelectorAll('input[name="runner-mode"]').forEach((input) => input.addEventListener("change", updateRunnerModeCopy));
elements.runnerHistoryRefresh.addEventListener("click", loadSpaceHistory);
$("billing-upgrade").addEventListener("click", explainBillingSetup);
$("cross-exam-open").addEventListener("click", openCrossExam);
$("world-map-cross-open").addEventListener("click", () => {
  elements.worldMapDialog.close();
  openCrossExam();
});
$("music-dialog-close").addEventListener("click", closeMusicDimension);
elements.musicDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeMusicDimension();
});
elements.musicDialogMinimize.addEventListener("click", minimizeMusicDimension);
elements.musicFooterMinimize.addEventListener("click", minimizeMusicDimension);
$("music-mini-open").addEventListener("click", openMusicDimension);
$("octave-overview-tab").addEventListener("click", () => setOctaveSpaceView("overview"));
$("octave-studio-tab").addEventListener("click", () => setOctaveSpaceView("studio"));
$("octave-quick-tab").addEventListener("click", () => setOctaveSpaceView("quick"));
$("octave-enter-studio").addEventListener("click", () => setOctaveSpaceView("studio"));
$("octave-enter-quick").addEventListener("click", () => setOctaveSpaceView("quick"));
elements.musicEnable.addEventListener("click", generateLocalSoundscape);
elements.musicDisable.addEventListener("click", disableMusicDimension);
elements.musicRewrite.addEventListener("click", async () => {
  rewriteMusicBlueprint();
  await persistMusicPreferences();
  showToast("创作描述已在本地重写。", 2200);
});
elements.musicCopyBlueprint.addEventListener("click", copyMusicBlueprint);
elements.musicCreationTempo.addEventListener("input", () => {
  elements.musicTempoOutput.textContent = `${elements.musicCreationTempo.value} BPM`;
});
elements.musicVocalProfile.addEventListener("change", async () => {
  state.music.vocalProfile = elements.musicVocalProfile.value;
  rewriteMusicBlueprint();
  await persistMusicPreferences();
});
document.querySelectorAll("[data-music-instrument]").forEach((input) => {
  input.addEventListener("change", async () => {
    const selected = [...document.querySelectorAll("[data-music-instrument]:checked")];
    if (!selected.length) {
      input.checked = true;
      showToast("至少保留一种乐器。", 2200);
      return;
    }
    state.music.creationInstruments = selected.map((item) => item.dataset.musicInstrument);
    rewriteMusicBlueprint();
    await persistMusicPreferences();
  });
});
document.querySelectorAll("[data-music-template]").forEach((button) => {
  button.addEventListener("click", async () => {
    applyMusicCreationTemplate(button.dataset.musicTemplate);
    await persistMusicPreferences();
  });
});
elements.musicPlayToggle.addEventListener("click", toggleMusicPlayback);
elements.musicMiniToggle.addEventListener("click", toggleMusicPlayback);
elements.musicMiniMute.addEventListener("click", toggleMusicMute);
elements.musicVolume.addEventListener("input", () => {
  elements.musicVolumeOutput.textContent = `${Math.round(Number(elements.musicVolume.value) * 100)}%`;
});
elements.musicVolume.addEventListener("change", () => changeMusicVolume(elements.musicVolume.value));
$("photon-projection-close").addEventListener("click", () => elements.photonDialog.close());
elements.photonDialog.addEventListener("cancel", (event) => {
  if (state.photon.loading) event.preventDefault();
});
elements.photonInspiration.addEventListener("input", () => {
  elements.photonInputCount.textContent = String(elements.photonInspiration.value.length);
});
document.querySelectorAll('input[name="photon-source"]').forEach((input) => {
  input.addEventListener("change", updatePhotonSourceMode);
});
document.querySelectorAll("[data-photon-style]").forEach((input) => {
  input.addEventListener("input", () => {
    const output = $(`photon-${input.dataset.photonStyle}-output`);
    if (output) output.textContent = input.value;
  });
});
elements.photonSkeleton.addEventListener("click", generatePhotonSkeleton);
elements.photonProject.addEventListener("click", startPhotonProjection);
elements.photonCopy.addEventListener("click", copyPhotonResult);
elements.photonSave.addEventListener("click", savePhotonCreation);
$("cross-exam-close").addEventListener("click", () => elements.crossExamDialog.close());
elements.crossExamRun.addEventListener("click", runCrossExam);
document.querySelectorAll("[data-cross-focus]").forEach((button) => {
  button.addEventListener("click", () => {
    elements.crossExamFocus.value = button.dataset.crossFocus;
    elements.crossExamFocus.focus();
  });
});
$("mobile-menu").addEventListener("click", () => openPanel(elements.conversationPanel));
$("panel-close").addEventListener("click", closePanels);
$("knowledge-toggle").addEventListener("click", () => openPanel(elements.knowledgePanel));
$("hero-evidence-open").addEventListener("click", () => {
  if (window.innerWidth <= 1180) {
    openPanel(elements.knowledgePanel);
    return;
  }
  elements.knowledgePanel.classList.remove("knowledge-panel--attention");
  elements.knowledgePanel.classList.add("knowledge-panel--attention");
  elements.knowledgePanel.querySelector(".upload-zone").scrollIntoView({ behavior: "smooth", block: "center" });
  window.setTimeout(() => elements.knowledgePanel.classList.remove("knowledge-panel--attention"), 1800);
});
$("knowledge-close").addEventListener("click", closePanels);
$("mobile-knowledge").addEventListener("click", () => openPanel(elements.knowledgePanel));
$("open-evidence").addEventListener("click", () => openPanel(elements.knowledgePanel));
elements.panelBackdrop.addEventListener("click", closePanels);
document.querySelectorAll("[data-mobile-workspace]").forEach((button) => {
  button.addEventListener("click", () => changeWorkspace(button.dataset.mobileWorkspace));
});
$("settings-button").addEventListener("click", openSettings);
$("sidebar-settings").addEventListener("click", openSettings);
$("logout-button").addEventListener("click", () => logout());
$("show-delete-account").addEventListener("click", () => elements.deleteAccountForm.classList.toggle("hidden"));
$("confirm-delete-account").addEventListener("click", deleteAccount);
$("accept-consent").addEventListener("click", acceptPrivacyConsent);
$("consent-logout").addEventListener("click", () => logout());
document.querySelectorAll("[data-launch]").forEach((button) => {
  button.addEventListener("click", () => launchProduct(button.dataset.launch));
});
document.querySelectorAll("[data-close-concept]").forEach((button) => {
  button.addEventListener("click", () => closeConcept(button.dataset.closeConcept));
});
window.addEventListener("online", updateNetwork);
window.addEventListener("online", retryDeviceRevocation);
window.addEventListener("storage", event => {
  if (state.ownerUsage && (event.key === OWNER_HINT || event.key === null)
      && ownerDevice.hint() !== "trusted") {
    // Revocation was initiated by another tab. Do not revoke a replacement grant.
    state.ownerUsage = false;
    void logout(false);
  }
});
window.addEventListener("offline", updateNetwork);
window.addEventListener("resize", () => { if (window.innerWidth > 1180) closePanels(); });

elements.adminUsageLauncher.addEventListener("click", openAdminUsage);
elements.adminUsageClose.addEventListener("click", () => elements.adminUsageDialog.close());
elements.adminUsageDialog.addEventListener("close", () => {
  stopAdminUsagePolling();
  elements.adminUsageToken.value = "";
  elements.trustDevice.checked = false;
});
elements.adminUsageAuth.addEventListener("submit", async (event) => {
  event.preventDefault();
  const token = elements.adminUsageToken.value.trim();
  if (!token || elements.adminUsageConnect.disabled) return;
  const trust = elements.trustDevice.checked && ownerDevice.enabled && state.user;
  const generation = usageGeneration;
  elements.adminUsageToken.value = "";
  elements.adminUsageConnect.disabled = true;
  elements.adminUsageConnect.querySelector("span").textContent = "正在验证…";
  elements.adminUsageError.textContent = "";
  try {
    if (trust) {
      await ownerDevice.bind(state.token, token);
      // Confirm that cookies are accepted before dropping the password session.
      try {
        if (generation !== usageGeneration || !(await resumeOwner(true))) throw new Error();
      } catch {
        await cancelDeviceAccess();
        throw new Error("此浏览器未完成绑定，请检查 Cookie 设置后重试。");
      }
      elements.trustDevice.checked = false;
      if (elements.adminUsageDialog.open) openAdminUsage();
      return;
    }
    adminUsageToken = token;
    if (!(await refreshAdminUsage()) || generation !== usageGeneration) {
      adminUsageToken = "";
      return;
    }
    elements.adminUsageAuth.classList.add("hidden");
    elements.adminUsageContent.classList.remove("hidden");
    if (elements.adminUsageDialog.open) startAdminUsagePolling(false);
  } catch (error) {
    if (generation !== usageGeneration) return;
    const messages = {
      401: "账号登录已过期或管理员 Token 不正确，请重新验证。",
      403: "仅指定账号可在同一站点绑定此浏览器。",
      503: "管理员免密登录尚未在服务器启用。",
    };
    elements.adminUsageError.textContent = messages[error.status] || "绑定失败，请检查网络及浏览器的 Cookie 设置。";
  } finally {
    elements.adminUsageConnect.disabled = false;
    elements.adminUsageConnect.querySelector("span").textContent = "连接实时数据";
  }
});
elements.adminUsageRefresh.addEventListener("click", refreshAdminUsage);
elements.adminUsageLock.addEventListener("click", lockAdminUsage);

initOblivionArchive({ notify: showToast });
setupProductSwitchers();
setupRotaryCompasses();

(async function bootstrap() {
  updateNetwork();
  await loadMusicPreferences();
  const initialParams = new URLSearchParams(window.location.search);
  if (state.usageRequested) elements.adminUsageLauncher.classList.remove("hidden");
  if (initialParams.get("start") === "register") openRegistrationFromLink();
  state.token = await storage.get(STORAGE_KEYS.token);
  // Stored workspace/product history never participates in startup routing.
  // It may describe a previous session, but every new/renewed session starts
  // at the Frostfire world map with a neutral workspace underneath it.
  state.workspace = "general";
  state.activeProduct = null;
  productLaunchReady = true;
  if (Capacitor.isNativePlatform() && !configuredApiBase) {
    elements.authError.textContent = "移动端构建尚未配置正式 HTTPS API 地址。";
  }
  retryDeviceRevocation();
  if (!state.token && ownerDevice.hint() === "trusted" && initialParams.get("start") !== "register") {
    elements.authSubmit.disabled = true;
    elements.authSubmit.querySelector("span").textContent = "正在验证此浏览器…";
    try {
      await resumeOwner();
    } catch (error) {
      elements.authError.textContent = [401, 403].includes(error.status)
        ? "此浏览器的信任已失效，请重新登录。"
        : "暂时无法自动登录，请刷新重试或手动登录。";
    } finally {
      elements.authSubmit.disabled = false;
      elements.authSubmit.querySelector("span").textContent = state.authMode === "register" ? "同意并创建账号" : "登录";
    }
  }
  if (!state.token) {
    if (state.usageRequested) openAdminUsage();
    queuedProductLaunch = null;
    await storage.remove(STORAGE_KEYS.pendingProduct);
    await storage.remove(STORAGE_KEYS.activeProduct);
    return;
  }
  try {
    if (!state.ownerUsage) state.user = await api("/auth/me");
    await enterApp();
  } catch (_) { await logout(false); }
})();
