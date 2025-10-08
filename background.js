// OAuth tokens
let accessToken = null;
let tokenExpiryTime = null;

// Auto-pause configuration
let autoPauseEnabled = true;
let autoPauseInterval = getRandomInterval(5, 10);
let autoPauseRestTime = getRandomRestTime(10, 15);
let recordsScrapedSinceLastAutoPause = 0;
let autoPauseTimeout = null;
let isInAutoPause = false;

// Scraping state (single source of truth)
let scrapingState = "idle"; // idle, scraping, paused, auto-paused, completed
let isScrapingActive = false;
let isPaused = false;
let scrapingResults = [];
let currentProfileIndex = 0;
let totalProfiles = 0;
let profileUrls = [];
let activeTabId = null;
let sessionSheetId = null; // Track which sheet this session is for
let sessionGid = null;

// Page load tracking
let pageLoadTimeout = null;
let pageReadinessTimeout = null;
let currentTabListener = null;

// Retry logic
let maxRetries = 2;
let currentRetryCount = 0;

// Auto-push configuration
let autoPushInterval = 10;
let lastPushIndex = 0;

// Daily limits
let maxScrapePerDay = 100;
let dailyScrapeCount = 0;
let lastScrapeDate = new Date().toDateString();

// Operation lock to prevent race conditions
let operationLock = false;

// Helper functions
function getRandomInterval(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

function getRandomRestTime(minMinutes, maxMinutes) {
    const minutes = Math.random() * (maxMinutes - minMinutes) + minMinutes;
    return Math.floor(minutes * 60 * 1000);
}

async function persistScrapedResults() {
    try {
        await chrome.storage.local.set({
            scrapedResults: scrapingResults,
            lastPushIndex: lastPushIndex
        });
        console.log(`✅ Persisted ${scrapingResults.length} results to storage`);
    } catch (error) {
        console.error("Failed to persist scraped results:", error);
    }
}

async function loadScrapedResults() {
    try {
        const stored = await chrome.storage.local.get(['scrapedResults', 'lastPushIndex']);

        if (stored.scrapedResults && Array.isArray(stored.scrapedResults)) {
            scrapingResults = stored.scrapedResults;
            console.log(`✅ Loaded ${scrapingResults.length} results from storage`);
        }

        if (stored.lastPushIndex !== undefined) {
            lastPushIndex = stored.lastPushIndex;
        }
    } catch (error) {
        console.error("Failed to load scraped results:", error);
    }
}

async function clearPersistedResults() {
    try {
        await chrome.storage.local.remove(['scrapedResults', 'lastPushIndex']);
        console.log("✅ Cleared persisted results from storage");
    } catch (error) {
        console.error("Failed to clear persisted results:", error);
    }
}

// State persistence
async function persistState() {
    try {
        const state = {
            scrapingState,
            isScrapingActive,
            isPaused,
            isInAutoPause,
            currentProfileIndex,
            totalProfiles,
            profileUrls,
            activeTabId,
            lastPushIndex,
            scrapingResultsCount: scrapingResults.length,
            dailyScrapeCount,
            lastScrapeDate,
            sessionSheetId,
            sessionGid,
            timestamp: Date.now()
        };

        await chrome.storage.local.set({ backgroundState: state });

        // ALSO persist the actual scraped results
        await persistScrapedResults();

        console.log("State persisted");
    } catch (error) {
        console.warn("Could not persist state:", error);
    }
}

// State restoration
async function restoreState() {
    try {
        const stored = await chrome.storage.local.get(['backgroundState']);

        if (stored.backgroundState) {
            const state = stored.backgroundState;
            const age = Date.now() - (state.timestamp || 0);

            // Only restore if state is less than 1 hour old
            if (age < 3600000) {
                scrapingState = state.scrapingState || "idle";
                currentProfileIndex = state.currentProfileIndex || 0;
                totalProfiles = state.totalProfiles || 0;
                lastPushIndex = state.lastPushIndex || 0;
                dailyScrapeCount = state.dailyScrapeCount || 0;
                lastScrapeDate = state.lastScrapeDate || new Date().toDateString();

                // Only restore arrays if they exist
                if (state.profileUrls && Array.isArray(state.profileUrls)) {
                    profileUrls = state.profileUrls;
                }

                // ALSO load the actual scraped results
                await loadScrapedResults();

                console.log(`State restored: ${scrapingState}, ${currentProfileIndex}/${totalProfiles}, ${scrapingResults.length} results`);

                // Check if we need to recover from auto-pause
                if (state.isInAutoPause) {
                    await recoverAutoPauseState();
                }
            } else {
                console.log("Stored state too old, starting fresh");
            }
        }
    } catch (error) {
        console.error("Error restoring state:", error);
    }
}

// OAuth authentication
async function authenticate() {
    return new Promise((resolve, reject) => {
        chrome.identity.launchWebAuthFlow(
            {
                url: `https://accounts.google.com/o/oauth2/auth?client_id=782044237037-47bhoo6r33grovhanh9u61bjuq6kbje8.apps.googleusercontent.com&response_type=token&redirect_uri=https://${chrome.runtime.id}.chromiumapp.org/&scope=https://www.googleapis.com/auth/spreadsheets`,
                interactive: true
            },
            (redirectUrl) => {
                if (chrome.runtime.lastError || !redirectUrl) {
                    reject(new Error(chrome.runtime.lastError?.message || "Authentication failed"));
                    return;
                }

                const urlParams = new URLSearchParams(new URL(redirectUrl).hash.substring(1));
                accessToken = urlParams.get("access_token");
                const expiresIn = urlParams.get("expires_in");
                tokenExpiryTime = Date.now() + (parseInt(expiresIn || "3600") * 1000);

                chrome.storage.local.set({ accessToken, tokenExpiryTime });
                resolve(accessToken);
            }
        );
    });
}

function isTokenValid(token, expiryTime) {
    if (!token || !expiryTime) return false;
    return Date.now() < (expiryTime - 300000); // 5 min buffer
}

async function getAccessToken() {
    if (accessToken && tokenExpiryTime && isTokenValid(accessToken, tokenExpiryTime)) {
        return accessToken;
    }

    const stored = await chrome.storage.local.get(["accessToken", "tokenExpiryTime"]);
    if (stored.accessToken && stored.tokenExpiryTime &&
        isTokenValid(stored.accessToken, stored.tokenExpiryTime)) {
        accessToken = stored.accessToken;
        tokenExpiryTime = stored.tokenExpiryTime;
        return accessToken;
    }

    return authenticate();
}

// Initialize daily limits
async function initializeDailyLimit() {
    const result = await chrome.storage.local.get(['dailyScrapeCount', 'lastScrapeDate', 'maxScrapePerDay']);
    const today = new Date().toDateString();

    if (result.lastScrapeDate === today) {
        dailyScrapeCount = result.dailyScrapeCount || 0;
    } else {
        dailyScrapeCount = 0;
        await chrome.storage.local.set({
            dailyScrapeCount: 0,
            lastScrapeDate: today
        });
    }

    maxScrapePerDay = result.maxScrapePerDay || 100;
    lastScrapeDate = today;
}

// Message handler
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    console.log(`Message received: ${request.action}, state: ${scrapingState}, lock: ${operationLock}`);

    const handleAsync = async () => {
        try {
            switch (request.action) {
                case "pageReady":
                    console.log(`📍 pageReady received: paused=${isPaused}, operationLock=${operationLock}, state=${scrapingState}`);

                    if (isPaused || operationLock || scrapingState !== "scraping") {
                        console.log(`⏭️ Ignoring pageReady - not actively scraping`);
                        return { status: "ignored" };
                    }

                    if (pageReadinessTimeout) {
                        clearTimeout(pageReadinessTimeout);
                        pageReadinessTimeout = null;
                    }

                    if (isLinkedIn404Page(request.url)) {
                        handlePageLoadError("Profile not found (404)");
                        return { status: "404_detected" };
                    }

                    if (request.hasContent) {
                        initiateProfileScraping();
                    } else {
                        handlePageLoadError("No LinkedIn content detected");
                    }

                    return { status: "acknowledged" };

                case "pauseScraping":
                    if (scrapingState !== "scraping") {
                        return { status: "not_scraping" };
                    }

                    isPaused = true;
                    isScrapingActive = false;
                    scrapingState = "paused";
                    cleanupAllOperations();

                    chrome.runtime.sendMessage({
                        action: "scrapingStopped",
                        completed: currentProfileIndex,
                        total: totalProfiles,
                        recordsSinceLastPush: scrapingResults.length - lastPushIndex
                    }).catch(() => { });

                    await persistState();
                    return { status: "paused", completed: currentProfileIndex };

                case "resumeScraping":
                    if (scrapingState !== "paused" && scrapingState !== "auto-paused") {
                        return { status: "error", message: "No paused session to resume" };
                    }

                    if (currentProfileIndex >= totalProfiles) {
                        return { status: "completed", message: "All profiles completed" };
                    }

                    // CRITICAL: Validate sheet hasn't changed
                    const currentStorage = await chrome.storage.local.get(['sheetId', 'gid']);
                    if (!sessionSheetId || !sessionGid) {
                        return {
                            status: "error",
                            message: "Session data missing. Please start a new scraping session."
                        };
                    }

                    if (currentStorage.sheetId !== sessionSheetId || currentStorage.gid !== sessionGid) {
                        console.error("Sheet changed during pause:", {
                            session: `${sessionSheetId}/${sessionGid}`,
                            current: `${currentStorage.sheetId}/${currentStorage.gid}`
                        });

                        // Clear stale session
                        scrapingState = "idle";
                        isScrapingActive = false;
                        isPaused = false;
                        profileUrls = [];
                        currentProfileIndex = 0;
                        totalProfiles = 0;
                        sessionSheetId = null;
                        sessionGid = null;

                        await persistState();

                        return {
                            status: "session_invalid",
                            message: "Sheet changed. Please start a new scraping session.",
                            requiresRefresh: true
                        };
                    }

                    // Get fresh active tab
                    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
                    if (tabs.length === 0) {
                        return { status: "error", message: "No active tab found" };
                    }

                    activeTabId = tabs[0].id;
                    isPaused = false;
                    operationLock = false;
                    isScrapingActive = true;
                    scrapingState = "scraping";

                    if (isInAutoPause && autoPauseTimeout) {
                        clearTimeout(autoPauseTimeout);
                        autoPauseTimeout = null;
                        isInAutoPause = false;
                        currentProfileIndex++;
                    }

                    chrome.runtime.sendMessage({
                        action: "scrapingResumed",
                        currentIndex: currentProfileIndex,
                        total: totalProfiles,
                        recordsSinceLastPush: scrapingResults.length - lastPushIndex
                    }).catch(() => { });

                    await persistState();
                    setTimeout(() => scrapeNextProfile(), 1000);
                    return { status: "resumed", currentIndex: currentProfileIndex };

                case "startScraping":
                    if (operationLock) {
                        return { status: "processing", message: "Already processing" };
                    }

                    if (isScrapingActive && scrapingState === "scraping" && !isPaused) {
                        return { status: "already_running", message: "Already scraping" };
                    }

                    operationLock = true;

                    profileUrls = request.urls || [];
                    if (!profileUrls.length) {
                        operationLock = false;
                        return { status: "error", message: "No URLs provided" };
                    }

                    activeTabId = request.tabId;
                    if (!activeTabId) {
                        operationLock = false;
                        return { status: "error", message: "No tab ID provided" };
                    }

                    // Validate tab exists
                    try {
                        await chrome.tabs.get(activeTabId);
                    } catch (error) {
                        operationLock = false;
                        return { status: "error", message: "Invalid tab ID" };
                    }

                    // Get current sheet info from storage
                    const sheetStorage = await chrome.storage.local.get(['sheetId', 'gid']);
                    sessionSheetId = sheetStorage.sheetId;
                    sessionGid = sheetStorage.gid;

                    if (!sessionSheetId || !sessionGid) {
                        operationLock = false;
                        return { status: "error", message: "Sheet information missing" };
                    }

                    console.log(`Starting new session for sheet: ${sessionSheetId}/${sessionGid}`);

                    // Reset state for fresh start
                    if (scrapingState !== "paused") {
                        scrapingResults = [];
                        currentProfileIndex = 0;
                        lastPushIndex = 0;
                        recordsScrapedSinceLastAutoPause = 0;
                    }

                    totalProfiles = profileUrls.length;
                    isPaused = false;
                    isScrapingActive = true;
                    scrapingState = "scraping";
                    operationLock = false;

                    await persistState();
                    setTimeout(() => scrapeNextProfile(), 100);

                    return {
                        status: "started",
                        totalProfiles: totalProfiles,
                        currentIndex: currentProfileIndex
                    };

                case "profileScraped":
                    if (isPaused) {
                        return { status: "ignored" };
                    }

                    handleProfileResult(request.profile, request.url);
                    return { status: "received" };

                case "cancelAutoPause":
                    if (!isInAutoPause) {
                        return { status: "not_in_auto_pause" };
                    }

                    if (autoPauseTimeout) {
                        clearTimeout(autoPauseTimeout);
                        autoPauseTimeout = null;
                    }

                    isInAutoPause = false;
                    await chrome.storage.local.remove(['autoPauseState']);

                    if (currentProfileIndex < totalProfiles) {
                        currentProfileIndex++;

                        if (currentProfileIndex < totalProfiles) {
                            isScrapingActive = true;
                            scrapingState = "scraping";

                            chrome.runtime.sendMessage({
                                action: "autoPauseEnded",
                                currentIndex: currentProfileIndex,
                                total: totalProfiles,
                                recordsSinceLastPush: scrapingResults.length - lastPushIndex,
                                naturalResume: false
                            }).catch(() => { });

                            await persistState();
                            setTimeout(() => scrapeNextProfile(), 1000);
                        } else {
                            finalizeScraping();
                        }
                    } else {
                        finalizeScraping();
                    }

                    return { status: "cancelled" };

                case "getScrapeStatus":
                    let autoPauseTimeRemaining = 0;
                    if (isInAutoPause) {
                        const stored = await chrome.storage.local.get(['autoPauseState']);
                        if (stored.autoPauseState) {
                            const elapsed = Date.now() - stored.autoPauseState.pauseStartTime;
                            autoPauseTimeRemaining = Math.max(0, Math.floor((stored.autoPauseState.restTime - elapsed) / 1000));
                        }
                    }

                    return {
                        status: scrapingState,
                        isActive: isScrapingActive,
                        currentIndex: currentProfileIndex,
                        total: totalProfiles,
                        isPaused: isPaused,
                        isInAutoPause: isInAutoPause,
                        autoPauseTimeRemaining: autoPauseTimeRemaining,
                        resultsCount: scrapingResults.length
                    };

                case "getScrapingResults":
                    return {
                        results: scrapingResults,
                        count: scrapingResults.length,
                        isActive: isScrapingActive,
                        currentIndex: currentProfileIndex,
                        total: totalProfiles,
                        state: scrapingState
                    };

                case "clearResults":
                    scrapingResults = [];
                    lastPushIndex = 0;

                    // ✅ CLEAR PERSISTED RESULTS from storage
                    await clearPersistedResults();
                    await persistState();

                    return { status: "cleared" };

                case "pushToSheets":
                    const previousState = scrapingState;
                    try {
                        await pushDataToSheets();
                        lastPushIndex = scrapingResults.length;

                        // ✅ CLEAR PERSISTED RESULTS after successful manual push
                        await clearPersistedResults();
                        await persistState();

                        chrome.runtime.sendMessage({
                            action: "pushCompleted",
                            preservedState: previousState,
                            resultCount: scrapingResults.length
                        }).catch(() => { });

                        return { success: true };
                    } catch (error) {
                        return { success: false, error: error.message };
                    }

                case "setAutoPushInterval":
                    autoPushInterval = request.interval || 10;
                    return { status: "success", interval: autoPushInterval };

                case "setMaxScrapePerDay":
                    maxScrapePerDay = request.maxLimit || 100;
                    await chrome.storage.local.set({ maxScrapePerDay: maxScrapePerDay });
                    return { status: "success", maxLimit: maxScrapePerDay };

                case "getAccessToken":
                    try {
                        const token = await getAccessToken();
                        return { token: token };
                    } catch (error) {
                        return { token: null, error: error.message };
                    }

                case "resetSession":
                    // Clear all memory state
                    profileUrls = [];
                    scrapingResults = [];
                    currentProfileIndex = 0;
                    totalProfiles = 0;
                    lastPushIndex = 0;
                    sessionSheetId = null;
                    sessionGid = null;
                    scrapingState = "idle";
                    isScrapingActive = false;
                    isPaused = false;
                    isInAutoPause = false;
                    recordsScrapedSinceLastAutoPause = 0;

                    // Clear all timeouts
                    cleanupAllOperations();

                    // Clear only session storage (NOT daily limits or settings)
                    await chrome.storage.local.remove([
                        'scrapedResults',
                        'lastPushIndex',
                        'resultsTimestamp',
                        'backgroundState',
                        'autoPauseState'
                    ]);

                    console.log("✅ Session reset completed");

                    return { status: "reset", message: "Session cleared successfully" };

                default:
                    return { status: "unknown_action" };
            }
        } catch (error) {
            console.error(`Error handling ${request.action}:`, error);
            return { status: "error", message: error.message };
        }
    };

    handleAsync().then(sendResponse);
    return true; // Keep message channel open
});

function cleanupAllOperations() {
    if (pageLoadTimeout) {
        clearTimeout(pageLoadTimeout);
        pageLoadTimeout = null;
    }

    if (pageReadinessTimeout) {
        clearTimeout(pageReadinessTimeout);
        pageReadinessTimeout = null;
    }

    if (autoPauseTimeout) {
        clearTimeout(autoPauseTimeout);
        autoPauseTimeout = null;
    }

    if (currentTabListener) {
        chrome.tabs.onUpdated.removeListener(currentTabListener);
        currentTabListener = null;
    }
}

function isLinkedIn404Page(url) {
    return url && (url.includes('/404/') || url.includes('linkedin.com/404') || url.endsWith('/404'));
}

function scrapeNextProfile() {
    if (!isScrapingActive || isPaused) {
        console.log("Scraping stopped");
        return;
    }

    if (currentProfileIndex >= profileUrls.length) {
        finalizeScraping();
        return;
    }

    currentRetryCount = 0;
    attemptProfileScraping();
}

function attemptProfileScraping() {
    if (isPaused || !isScrapingActive) {
        return;
    }

    cleanupPageLoadListeners();

    const url = getCurrentProfileUrl();
    if (!url) {
        console.error("Cannot get valid URL");
        currentProfileIndex++;
        if (currentProfileIndex < totalProfiles) {
            setTimeout(() => attemptProfileScraping(), 1000);
        } else {
            finalizeScraping();
        }
        return;
    }

    if (!url.includes('linkedin.com') || url.includes('/404')) {
        console.warn(`Invalid LinkedIn URL: ${url}`);
        handlePageLoadError("Invalid LinkedIn URL");
        return;
    }

    console.log(`Scraping profile ${currentProfileIndex + 1}/${totalProfiles}`);

    chrome.tabs.update(activeTabId, { url: url }, (tab) => {
        if (chrome.runtime.lastError) {
            console.error("Failed to navigate tab:", chrome.runtime.lastError);
            handleNavigationError();
            return;
        }
        setupEnhancedPageLoadDetection();
    });
}

function getCurrentProfileUrl() {
    if (!profileUrls || !Array.isArray(profileUrls) ||
        currentProfileIndex < 0 || currentProfileIndex >= profileUrls.length) {
        return null;
    }

    const url = profileUrls[currentProfileIndex];
    if (!url || typeof url !== 'string') {
        return null;
    }

    return url.trim();
}

function setupEnhancedPageLoadDetection() {
    if (isPaused) return;

    cleanupPageLoadListeners();

    let lastCompleteTime = 0;
    const DEBOUNCE_DELAY = 1000; // Ignore multiple "complete" events within 1 second

    currentTabListener = (tabId, changeInfo, tab) => {
        if (isPaused) return;

        if (tabId === activeTabId && changeInfo.status === "complete") {
            const now = Date.now();

            // Debounce: ignore if we just processed a complete event
            if (now - lastCompleteTime < DEBOUNCE_DELAY) {
                console.log("⏭️ Ignoring duplicate 'complete' event (debounced)");
                return;
            }

            lastCompleteTime = now;

            if (pageLoadTimeout) {
                clearTimeout(pageLoadTimeout);
                pageLoadTimeout = null;
            }

            setupContentReadinessTimeout(3000);
        }
    };

    chrome.tabs.onUpdated.addListener(currentTabListener);

    pageLoadTimeout = setTimeout(() => {
        if (isPaused) return;
        console.warn("⚠️ Page load timeout (8s)"); // Increased from 6s
        setupContentReadinessTimeout(3000);
    }, 8000); // Increased timeout
}

function setupContentReadinessTimeout(timeout = 3000) {
    pageReadinessTimeout = setTimeout(() => {
        if (isPaused) {
            return;
        }
        console.warn("Content script timeout");
        attemptDirectScraping();
    }, timeout);
}

function attemptDirectScraping() {
    if (isPaused) {
        return;
    }

    chrome.scripting.executeScript({
        target: { tabId: activeTabId },
        files: ['content.js']
    }).then(() => {
        setTimeout(async () => {
            if (isPaused) {
                return;
            }

            try {
                await chrome.tabs.sendMessage(activeTabId, { action: "scrapeProfile" });
            } catch (error) {
                console.error("Content script communication failed:", error);
                if (!isPaused) {
                    handlePageLoadError("Content script not responding");
                }
            }
        }, 1000);
    }).catch((error) => {
        if (!isPaused) {
            console.warn("Script injection failed:", error);
            handlePageLoadError("Script injection failed");
        }
    });
}

async function initiateProfileScraping() {
    if (isPaused) return;

    cleanupPageLoadListeners();

    // Increased initial delay for LinkedIn to settle
    setTimeout(async () => {
        if (isPaused) return;

        try {
            if (!activeTabId) throw new Error("No active tab ID");

            const tab = await chrome.tabs.get(activeTabId);
            if (!tab) throw new Error("Tab no longer exists");

            // Wait for tab to be fully loaded
            let waitAttempts = 0;
            while (tab.status !== 'complete' && waitAttempts < 10) {
                await new Promise(resolve => setTimeout(resolve, 500));
                waitAttempts++;
            }

            // Additional wait for LinkedIn SPA to settle
            await new Promise(resolve => setTimeout(resolve, 2000));

            // Ping with more attempts and longer delays
            let scriptReady = false;
            let pingAttempts = 0;
            const maxPingAttempts = 5; // Increased from 3

            while (!scriptReady && pingAttempts < maxPingAttempts) {
                try {
                    const pingResponse = await Promise.race([
                        chrome.tabs.sendMessage(activeTabId, { action: "ping" }),
                        new Promise((_, reject) => setTimeout(() => reject(new Error('Ping timeout')), 3000)) // Increased to 3s
                    ]);

                    scriptReady = pingResponse && pingResponse.status === "ready";
                    if (scriptReady) {
                        console.log(`✅ Content script ready (attempt ${pingAttempts + 1})`);
                        break;
                    }
                } catch (pingError) {
                    pingAttempts++;
                    console.log(`⚠️ Ping attempt ${pingAttempts}/${maxPingAttempts} failed`);

                    if (pingAttempts < maxPingAttempts) {
                        // Exponential backoff
                        await new Promise(resolve => setTimeout(resolve, 1000 * pingAttempts));
                    }
                }
            }

            // If ping failed, reinject
            if (!scriptReady) {
                console.log("📌 Content script not responding, reinjecting...");

                try {
                    await chrome.scripting.executeScript({
                        target: { tabId: activeTabId },
                        files: ['content.js']
                    });

                    // Longer wait after injection
                    await new Promise(resolve => setTimeout(resolve, 3000));

                    const verifyPing = await chrome.tabs.sendMessage(activeTabId, { action: "ping" });
                    if (!verifyPing || verifyPing.status !== "ready") {
                        throw new Error("Content script still not ready after injection");
                    }
                    console.log("✅ Content script verified after injection");
                } catch (injectError) {
                    throw new Error(`Failed to inject content script: ${injectError.message}`);
                }
            }

            console.log("📤 Sending scrapeProfile command...");

            // Increased timeout for actual scraping
            const scrapeResponse = await Promise.race([
                chrome.tabs.sendMessage(activeTabId, { action: "scrapeProfile" }),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Scrape timeout')), 20000)) // Increased to 20s
            ]);

            console.log("✅ Scrape command acknowledged");

        } catch (error) {
            console.error("❌ Failed to initiate scraping:", error);

            if (!isPaused) {
                if (error.message.includes("Could not establish connection") ||
                    error.message.includes("message channel closed") ||
                    error.message.includes("No tab with id") ||
                    error.message.includes("Tab no longer exists")) {

                    // These errors mean the page reloaded or tab closed
                    if (currentRetryCount < maxRetries) {
                        console.log(`🔄 Page reload detected, will retry (${currentRetryCount + 1}/${maxRetries})`);
                        handlePageLoadError("Page reloaded during scraping");
                    } else {
                        console.error("❌ Max retries reached - page keeps reloading");
                        handlePageLoadError("Page repeatedly reloaded");
                    }
                } else if (currentRetryCount < maxRetries) {
                    handlePageLoadError("Content script communication failed");
                } else {
                    handlePageLoadError("Max retries reached");
                }
            }
        }
    }, 8000); // Increased from 2000ms to 8000ms
}

function handlePageLoadError(errorReason) {
    if (isPaused) {
        return;
    }

    console.error(`Page load error: ${errorReason}`);

    const url = getCurrentProfileUrl();
    if (!url) {
        finalizeScraping();
        return;
    }

    if (errorReason.includes("404")) {
        currentProfileIndex++;
        cleanupPageLoadListeners();

        chrome.runtime.sendMessage({
            action: "scrapingProgress",
            currentIndex: currentProfileIndex,
            total: totalProfiles,
            currentUrl: url,
            profile: null,
            recordsSinceLastPush: scrapingResults.length - lastPushIndex,
            validRecordsCount: scrapingResults.length,
            profileStatus: 'skipped_404'
        }).catch(() => { });

        continueToNextProfile();
        return;
    }

    if (currentRetryCount < maxRetries) {
        currentRetryCount++;
        console.log(`Retrying (${currentRetryCount}/${maxRetries})`);
        cleanupPageLoadListeners();
        setTimeout(() => attemptProfileScraping(), 2000);
        return;
    }

    console.error("Max retries exceeded");

    const errorProfile = {
        "Name": `ERROR: ${errorReason}`,
        "Designation": "",
        "Current Position": "",
        "Location": "",
        "City": "",
        "State": "",
        "Country": "",
        "Followers": "",
        "Connections": "",
        "Experience": "",
        "Education": "",
        "Skills": "",
        "Interests": "",
        "About": "",
        "Profile Url": url
    };

    cleanupPageLoadListeners();
    handleProfileResult(errorProfile, url);
}

function handleNavigationError() {
    console.error("Navigation failed");
    if (!isPaused) {
        handlePageLoadError("Navigation failed");
    }
}

function cleanupPageLoadListeners() {
    if (currentTabListener) {
        chrome.tabs.onUpdated.removeListener(currentTabListener);
        currentTabListener = null;
    }

    if (pageLoadTimeout) {
        clearTimeout(pageLoadTimeout);
        pageLoadTimeout = null;
    }

    if (pageReadinessTimeout) {
        clearTimeout(pageReadinessTimeout);
        pageReadinessTimeout = null;
    }
}

async function handleProfileResult(profile, url) {
    if (isPaused) {
        return;
    }

    if (!url) {
        url = getCurrentProfileUrl() || "Unknown URL";
    }

    const is404 = profile.Name && profile.Name.includes('404');
    const hasValidData = profile.Name &&
        profile.Name.trim() &&
        !profile.Name.startsWith('ERROR:') &&
        profile.Name !== 'Unknown' &&
        profile.Name.length > 1 &&
        !is404;

    if (is404 || isLinkedIn404Page(url)) {
        currentProfileIndex++;

        chrome.runtime.sendMessage({
            action: "scrapingProgress",
            currentIndex: currentProfileIndex,
            total: totalProfiles,
            currentUrl: url,
            profile: null,
            recordsSinceLastPush: scrapingResults.length - lastPushIndex,
            validRecordsCount: scrapingResults.length,
            profileStatus: 'skipped_404'
        }).catch(() => { });

        continueToNextProfile();
        return;
    }

    if (hasValidData) {
        scrapingResults.push(profile);
        recordsScrapedSinceLastAutoPause++;
        console.log(`✅ Added profile to results. Total: ${scrapingResults.length}, URL: ${profile["Profile Url"]}`);

        // ✅ PERSIST RESULTS IMMEDIATELY after adding new profile
        await persistScrapedResults();
        await persistState();
    } else {
        console.warn(`⚠️ Profile has no valid data, not adding to results. Name: ${profile.Name}`);
    }

    const recordsSinceLastPush = scrapingResults.length - lastPushIndex;

    // Check auto-pause
    if (autoPauseEnabled && hasValidData &&
        recordsScrapedSinceLastAutoPause >= autoPauseInterval &&
        !isInAutoPause) {
        console.log(`Auto-pause after ${recordsScrapedSinceLastAutoPause} records`);
        recordsScrapedSinceLastAutoPause = 0;
        triggerAutoPause();
        return;
    }

    currentProfileIndex++;

    // Check daily limit
    if (hasValidData) {
        dailyScrapeCount++;
        const today = new Date().toDateString();
        await chrome.storage.local.set({
            dailyScrapeCount: dailyScrapeCount,
            lastScrapeDate: today
        });

        chrome.runtime.sendMessage({
            action: "dailyScrapeCountUpdated",
            count: dailyScrapeCount
        }).catch(() => { });

        if (dailyScrapeCount >= maxScrapePerDay) {
            console.log(`Daily limit reached: ${maxScrapePerDay}`);
            chrome.runtime.sendMessage({
                action: "dailyLimitReached",
                count: dailyScrapeCount,
                maxLimit: maxScrapePerDay
            }).catch(() => { });

            finalizeScraping();
            return;
        }
    }

    // Check auto-push
    if (hasValidData && recordsSinceLastPush >= autoPushInterval) {
        chrome.runtime.sendMessage({
            action: "autoPushStarted",
            currentIndex: currentProfileIndex,
            total: totalProfiles,
            recordCount: scrapingResults.length
        }).catch(() => { });

        try {
            await pushDataToSheets();
            lastPushIndex = scrapingResults.length;

            // ✅ CLEAR PERSISTED RESULTS after successful push
            await clearPersistedResults();

            chrome.runtime.sendMessage({
                action: "autoPushCompleted",
                currentIndex: currentProfileIndex,
                total: totalProfiles,
                recordCount: scrapingResults.length
            }).catch(() => { });
        } catch (error) {
            console.error("Auto-push failed:", error);
            chrome.runtime.sendMessage({
                action: "autoPushError",
                error: error.message,
                currentIndex: currentProfileIndex,
                total: totalProfiles
            }).catch(() => { });
        }

        continueToNextProfile();
    } else {
        chrome.runtime.sendMessage({
            action: "scrapingProgress",
            currentIndex: currentProfileIndex,
            total: totalProfiles,
            currentUrl: url,
            profile: hasValidData ? profile : null,
            recordsSinceLastPush: scrapingResults.length - lastPushIndex,
            validRecordsCount: scrapingResults.length,
            profileStatus: hasValidData ? 'success' : 'failed'
        }).catch(() => { });

        continueToNextProfile();
    }
}


function continueToNextProfile() {
    if (currentProfileIndex < totalProfiles && isScrapingActive && !isPaused) {
        const delay = Math.random() * 1000 + 1500;
        setTimeout(scrapeNextProfile, delay);
    } else {
        finalizeScraping();
    }
}

async function triggerAutoPause() {
    if (isInAutoPause) return;

    console.log(`Auto-pause at profile ${currentProfileIndex + 1}/${totalProfiles}`);

    isInAutoPause = true;
    isScrapingActive = false;
    scrapingState = "auto-paused";

    const currentRestTime = autoPauseRestTime;

    try {
        const stateToStore = {
            isInAutoPause: true,
            pauseStartTime: Date.now(),
            restTime: currentRestTime,
            currentIndex: currentProfileIndex,
            totalProfiles: totalProfiles,
            recordsScrapedSinceLastAutoPause: recordsScrapedSinceLastAutoPause,
            profileUrls: profileUrls,
            activeTabId: activeTabId,
            lastPushIndex: lastPushIndex,
            autoPushInterval: autoPushInterval
        };

        await chrome.storage.local.set({ autoPauseState: stateToStore });
        console.log("Auto-pause state stored");
    } catch (error) {
        console.error("Failed to store auto-pause state:", error);
    }

    // Generate new random intervals for next auto-pause
    autoPauseInterval = getRandomInterval(5, 10);
    autoPauseRestTime = getRandomRestTime(5, 10);

    chrome.runtime.sendMessage({
        action: "autoPauseStarted",
        currentIndex: currentProfileIndex + 1,
        total: totalProfiles,
        restTime: currentRestTime,
        recordsProcessed: recordsScrapedSinceLastAutoPause
    }).catch(() => { });

    autoPauseTimeout = setTimeout(() => {
        resumeFromAutoPause();
    }, currentRestTime);
}

async function resumeFromAutoPause() {
    if (!isInAutoPause) {
        return;
    }

    try {
        console.log(`Resuming from auto-pause at profile ${currentProfileIndex + 1}/${totalProfiles}`);

        if (autoPauseTimeout) {
            clearTimeout(autoPauseTimeout);
            autoPauseTimeout = null;
        }

        if (!profileUrls || profileUrls.length === 0) {
            console.error("No profile URLs to resume");
            finalizeScraping();
            return;
        }

        currentProfileIndex++;

        if (currentProfileIndex >= totalProfiles) {
            await chrome.storage.local.remove(['autoPauseState']);
            finalizeScraping();
            return;
        }

        // Validate tab still exists
        let tabIsValid = false;
        if (activeTabId) {
            try {
                await chrome.tabs.get(activeTabId);
                tabIsValid = true;
            } catch (error) {
                console.error("Tab no longer exists:", error);
                activeTabId = null;
            }
        }

        if (!tabIsValid) {
            console.error("No valid tab for resume");
            await chrome.storage.local.remove(['autoPauseState']);
            finalizeScraping();
            return;
        }

        const recordsSinceLastPush = scrapingResults.length - lastPushIndex;

        // Check if auto-push needed before resuming
        if (recordsSinceLastPush >= autoPushInterval) {
            isInAutoPause = false;
            isScrapingActive = false;
            scrapingState = "auto-paused";

            await chrome.storage.local.remove(['autoPauseState']);

            chrome.runtime.sendMessage({
                action: "autoPushStarted",
                currentIndex: currentProfileIndex,
                total: totalProfiles,
                recordCount: recordsSinceLastPush,
                isResumeAutoPush: true
            }).catch(() => { });

            try {
                await pushDataToSheets();
                lastPushIndex = scrapingResults.length;
                await clearPersistedResults();
                chrome.runtime.sendMessage({
                    action: "autoPushCompleted",
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    recordCount: scrapingResults.length,
                    isResumeAutoPush: true
                }).catch(() => { });

                isScrapingActive = true;
                scrapingState = "scraping";

                chrome.runtime.sendMessage({
                    action: "autoPauseEnded",
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    recordsSinceLastPush: 0,
                    naturalResume: true
                }).catch(() => { });

                await persistState();
                setTimeout(() => scrapeNextProfile(), 2000);

            } catch (error) {
                console.error("Resume auto-push failed:", error);

                chrome.runtime.sendMessage({
                    action: "autoPushError",
                    error: error.message,
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    isResumeAutoPush: true
                }).catch(() => { });

                isScrapingActive = true;
                scrapingState = "scraping";

                chrome.runtime.sendMessage({
                    action: "autoPauseEnded",
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    recordsSinceLastPush: recordsSinceLastPush,
                    naturalResume: true
                }).catch(() => { });

                await persistState();
                setTimeout(() => scrapeNextProfile(), 2000);
            }
        } else {
            // Resume without push
            isInAutoPause = false;
            isScrapingActive = true;
            scrapingState = "scraping";

            await chrome.storage.local.remove(['autoPauseState']);

            chrome.runtime.sendMessage({
                action: "autoPauseEnded",
                currentIndex: currentProfileIndex,
                total: totalProfiles,
                recordsSinceLastPush: recordsSinceLastPush,
                naturalResume: true
            }).catch(() => { });

            await persistState();
            setTimeout(() => scrapeNextProfile(), 2000);
        }

    } catch (error) {
        console.error("Error in resumeFromAutoPause:", error);

        isInAutoPause = false;
        if (autoPauseTimeout) {
            clearTimeout(autoPauseTimeout);
            autoPauseTimeout = null;
        }
        await chrome.storage.local.remove(['autoPauseState']);

        if (currentProfileIndex < totalProfiles && profileUrls && profileUrls.length > 0) {
            currentProfileIndex++;
            isScrapingActive = true;
            scrapingState = "scraping";
            setTimeout(() => scrapeNextProfile(), 3000);
        } else {
            finalizeScraping();
        }
    }
}

async function finalizeScraping() {
    isScrapingActive = false;
    isPaused = false;
    scrapingState = "completed";

    cleanupAllOperations();

    const remainingRecords = scrapingResults.length - lastPushIndex;

    // Final push if there are remaining records
    if (remainingRecords > 0) {
        chrome.runtime.sendMessage({
            action: "autoPushStarted",
            currentIndex: currentProfileIndex,
            total: totalProfiles,
            recordCount: remainingRecords,
            isFinalPush: true
        }).catch(() => { });

        try {
            await pushDataToSheets();
            lastPushIndex = scrapingResults.length;

            // ✅ CLEAR PERSISTED RESULTS after final push
            await clearPersistedResults();

            chrome.runtime.sendMessage({
                action: "autoPushCompleted",
                currentIndex: currentProfileIndex,
                total: totalProfiles,
                recordCount: scrapingResults.length,
                isFinalPush: true
            }).catch(() => { });

        } catch (error) {
            console.error("Final auto-push failed:", error);
            chrome.runtime.sendMessage({
                action: "autoPushError",
                error: error.message,
                isFinalPush: true,
                currentIndex: currentProfileIndex,
                total: totalProfiles
            }).catch(() => { });
        }
    }

    chrome.runtime.sendMessage({
        action: "scrapingCompleted",
        total: scrapingResults.length,
        results: scrapingResults
    }).catch(() => { });

    await persistState();
}

async function pushDataToSheets() {
    if (scrapingResults.length === 0) {
        throw new Error("No scraped data to push");
    }

    console.log(`Pushing ${scrapingResults.length} results to sheets`);

    try {
        const token = await getAccessToken();
        if (!token) {
            throw new Error("Failed to get access token");
        }

        const { sheetId, gid } = await new Promise(resolve =>
            chrome.storage.local.get(["sheetId", "gid"], resolve)
        );

        if (!sheetId || !gid) {
            throw new Error("Missing sheet ID or GID");
        }

        // Get sheet metadata
        const metadataResponse = await fetch(
            `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}?fields=sheets.properties`,
            {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json"
                }
            }
        );

        if (!metadataResponse.ok) {
            throw new Error(`Failed to get spreadsheet metadata: ${metadataResponse.status}`);
        }

        const metadata = await metadataResponse.json();
        const targetSheet = metadata.sheets.find(
            sheet => sheet.properties.sheetId.toString() === gid.toString()
        );

        if (!targetSheet) {
            throw new Error(`Sheet with GID ${gid} not found`);
        }

        const workingSheetName = targetSheet.properties.title;
        console.log(`Working with sheet: ${workingSheetName}`);

        // Get current sheet data
        const sheetRange = `'${workingSheetName}'`;
        const sheetResponse = await fetch(
            `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(sheetRange)}?majorDimension=ROWS`,
            {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json"
                }
            }
        );

        if (!sheetResponse.ok) {
            throw new Error(`Failed to fetch sheet data: ${sheetResponse.status}`);
        }

        const sheetData = await sheetResponse.json();
        const rows = sheetData.values || [];

        if (rows.length === 0) {
            throw new Error("No data found in sheet");
        }

        let headerRow = rows[0];

        // Define required columns
        const requiredColumns = [
            "Person - Designation",
            "Person - Current Position",
            "Person - Location",
            "Person - City",
            "Person - State",
            "Person - Country",
            "Person - Followers",
            "Person - Connections",
            "Person - Experience",
            "Person - Education",
            "Person - Skills",
            "Person - Interests",
            "Person - About"
        ];

        // Add missing columns
        const missingColumns = requiredColumns.filter(col => !headerRow.includes(col));

        if (missingColumns.length > 0) {
            console.log(`Adding ${missingColumns.length} missing columns`);
            headerRow = [...headerRow, ...missingColumns];

            const headerRange = `'${workingSheetName}'!A1:${columnToLetter(headerRow.length)}1`;
            await updateSheet(sheetId, headerRange, [headerRow]);

            await new Promise(resolve => setTimeout(resolve, 1000));
        }

        // Find LinkedIn URL column
        const urlIndex = headerRow.indexOf("Person - LinkedIn");
        if (urlIndex === -1) {
            throw new Error("'Person - LinkedIn' column not found");
        }

        console.log(`📍 LinkedIn URL column index: ${urlIndex}`);
        console.log(`📊 Sheet has ${rows.length - 1} data rows (excluding header)`);
        console.log(`📊 Scraped results: ${scrapingResults.length} profiles`);

        // Sample the first few URLs from sheet for debugging
        console.log(`📋 Sample sheet URLs:`);
        for (let i = 1; i <= Math.min(3, rows.length - 1); i++) {
            if (rows[i][urlIndex]) {
                console.log(`  Row ${i}: ${rows[i][urlIndex].substring(0, 60)}...`);
            }
        }

        console.log(`📋 Sample scraped URLs:`);
        for (let i = 0; i < Math.min(3, scrapingResults.length); i++) {
            if (scrapingResults[i]["Profile Url"]) {
                console.log(`  Profile ${i + 1}: ${scrapingResults[i]["Profile Url"].substring(0, 60)}...`);
            }
        }

        // Field mapping
        const fieldMapping = {
            "Designation": "Person - Designation",
            "Current Position": "Person - Current Position",
            "Location": "Person - Location",
            "City": "Person - City",
            "State": "Person - State",
            "Country": "Person - Country",
            "Followers": "Person - Followers",
            "Connections": "Person - Connections",
            "Experience": "Person - Experience",
            "Education": "Person - Education",
            "Skills": "Person - Skills",
            "Interests": "Person - Interests",
            "About": "Person - About"
        };

        let updatedCount = 0;
        let skippedCount = 0;
        let noMatchCount = 0;

        // Process each scraped profile
        for (const profile of scrapingResults) {
            if (!profile["Profile Url"]) {
                console.warn(`⚠️ Profile missing URL, skipping`);
                skippedCount++;
                continue;
            }

            const normalizeUrl = (url) => {
                if (!url) return "";
                let normalized = url.toString().trim()
                    .replace(/\/$/, "")
                    .replace(/^https?:\/\//, "http://")  // Force http
                    .toLowerCase();

                // Ensure www. is present
                if (!normalized.includes('www.')) {
                    normalized = normalized.replace('http://linkedin.com', 'http://www.linkedin.com');
                }

                return normalized;
            };

            const profileUrl = normalizeUrl(profile["Profile Url"]);
            console.log(`🔍 Looking for match: ${profileUrl.substring(0, 50)}...`);

            const matchIndex = rows.findIndex((r, i) => {
                if (i === 0) return false;
                if (!r[urlIndex]) return false;

                const rowUrl = normalizeUrl(r[urlIndex]);
                const matches = rowUrl === profileUrl;

                if (matches) {
                    console.log(`  ✅ Found match at row ${i}: ${rowUrl.substring(0, 50)}...`);
                }

                return matches;
            });

            if (matchIndex === -1) {
                console.warn(`❌ No matching row for: ${profile["Profile Url"]}`);
                console.warn(`   Normalized: ${profileUrl}`);
                console.warn(`   This profile will NOT be pushed to sheets`);
                noMatchCount++;
                continue;
            }

            let currentRow = [...rows[matchIndex]];

            while (currentRow.length < headerRow.length) {
                currentRow.push("");
            }

            let updatesCount = 0;

            headerRow.forEach((header, colIndex) => {
                if (requiredColumns.includes(header)) {
                    const scrapedDataKey = Object.keys(fieldMapping).find(key =>
                        fieldMapping[key] === header
                    );

                    if (scrapedDataKey && profile[scrapedDataKey]) {
                        const newValue = profile[scrapedDataKey];
                        const currentValue = currentRow[colIndex] || "";

                        if (currentValue !== newValue &&
                            newValue.trim() &&
                            !newValue.startsWith("ERROR:") &&
                            newValue !== "Unknown") {
                            currentRow[colIndex] = newValue;
                            updatesCount++;
                        }
                    }
                }
            });

            if (updatesCount > 0) {
                console.log(`  📝 Updating row ${matchIndex + 1} with ${updatesCount} field changes`);

                try {
                    const lastCol = columnToLetter(currentRow.length);
                    const updateRange = `'${workingSheetName}'!A${matchIndex + 1}:${lastCol}${matchIndex + 1}`;

                    await updateSheet(sheetId, updateRange, [currentRow]);
                    updatedCount++;

                    await new Promise(resolve => setTimeout(resolve, 500));
                } catch (error) {
                    console.error(`Failed to update row ${matchIndex + 1}:`, error);
                    throw error;
                }
            } else {
                console.log(`  ⏭️ Skipping row ${matchIndex + 1} - no new data to add (all fields already filled or extracted data empty)`);
            }
        }

        console.log(`Push completed. Updated ${updatedCount} rows`);
        console.log(`📊 Push summary: ${updatedCount} updated, ${skippedCount} skipped (no URL), ${noMatchCount} no match found`);

        if (noMatchCount > 0) {
            console.warn(`⚠️ WARNING: ${noMatchCount} profiles could not be matched to sheet rows!`);
            console.warn(`⚠️ This usually means the LinkedIn URLs in your sheet don't match the scraped URLs`);
        }

        await persistState();

    } catch (error) {
        console.error("Error in pushDataToSheets:", error);
        throw error;
    }
}

async function updateSheet(spreadsheetId, range, values) {
    const token = await getAccessToken();

    const response = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}?valueInputOption=RAW`,
        {
            method: "PUT",
            headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ values })
        }
    );

    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Google Sheets API error: ${response.status} - ${errText}`);
    }

    return await response.json();
}

function columnToLetter(column) {
    let temp, letter = '';
    while (column > 0) {
        temp = (column - 1) % 26;
        letter = String.fromCharCode(temp + 65) + letter;
        column = (column - temp - 1) / 26;
    }
    return letter;
}

async function recoverAutoPauseState() {
    try {
        const stored = await chrome.storage.local.get(['autoPauseState']);

        if (stored.autoPauseState && stored.autoPauseState.isInAutoPause) {
            console.log("Recovering auto-pause state");

            const pauseState = stored.autoPauseState;
            const elapsed = Date.now() - pauseState.pauseStartTime;
            const remaining = pauseState.restTime - elapsed;

            isInAutoPause = true;
            currentProfileIndex = pauseState.currentIndex || 0;
            totalProfiles = pauseState.totalProfiles || 0;
            recordsScrapedSinceLastAutoPause = pauseState.recordsScrapedSinceLastAutoPause || 0;
            scrapingState = "auto-paused";
            isScrapingActive = false;

            if (pauseState.profileUrls) profileUrls = pauseState.profileUrls;
            if (pauseState.activeTabId) activeTabId = pauseState.activeTabId;
            if (pauseState.lastPushIndex !== undefined) lastPushIndex = pauseState.lastPushIndex;
            if (pauseState.autoPushInterval) autoPushInterval = pauseState.autoPushInterval;

            if (currentProfileIndex >= totalProfiles) {
                await chrome.storage.local.remove(['autoPauseState']);
                finalizeScraping();
                return;
            }

            if (remaining > 1000) {
                console.log(`Resuming auto-pause timer with ${Math.floor(remaining / 1000)}s remaining`);
                autoPauseTimeout = setTimeout(() => resumeFromAutoPause(), remaining);
            } else {
                console.log("Auto-pause should have ended, resuming immediately");
                resumeFromAutoPause();
            }
        }
    } catch (error) {
        console.error("Error recovering auto-pause state:", error);
        await chrome.storage.local.remove(['autoPauseState']);
    }
}

// Heartbeat to detect stuck auto-pause
setInterval(async () => {
    try {
        if (isInAutoPause && !autoPauseTimeout) {
            console.error("Auto-pause timeout missing, recovering");

            const stored = await chrome.storage.local.get(['autoPauseState']);
            if (stored.autoPauseState) {
                const elapsed = Date.now() - stored.autoPauseState.pauseStartTime;
                const remaining = stored.autoPauseState.restTime - elapsed;

                if (remaining > 1000) {
                    autoPauseTimeout = setTimeout(() => resumeFromAutoPause(), remaining);
                } else {
                    resumeFromAutoPause();
                }
            } else {
                isInAutoPause = false;
                if (currentProfileIndex < totalProfiles && profileUrls.length > 0) {
                    isScrapingActive = true;
                    scrapingState = "scraping";
                    scrapeNextProfile();
                }
            }
        }
    } catch (error) {
        console.error("Error in heartbeat:", error);
    }
}, 10000);

// Initialize on startup
chrome.runtime.onStartup.addListener(async () => {
    await restoreState();
    await initializeDailyLimit();
    await recoverAutoPauseState();
});

chrome.runtime.onInstalled.addListener(async () => {
    await restoreState();
    await initializeDailyLimit();
    await recoverAutoPauseState();
});

// Initialize immediately
(async () => {
    await restoreState();
    await initializeDailyLimit();
    await recoverAutoPauseState();
})();