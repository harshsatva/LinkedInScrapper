let accessToken = null;
let tokenExpiryTime = null;
let autoPauseEnabled = true;
let autoPauseInterval = getRandomInterval(5, 10);
let autoPauseRestTime = getRandomRestTime(10, 15);
let recordsScrapedSinceLastAutoPause = 0;
let autoPauseTimeout = null;
let isInAutoPause = false;
let isScrapingActive = false;
let scrapingResults = [];
let currentProfileIndex = 0;
let totalProfiles = 0;
let profileUrls = [];
let activeTabId = null;
let isPaused = false;
let scrapingState = "idle";
let pageLoadTimeout = null;
let pageReadinessTimeout = null;
let maxRetries = 2;
let currentRetryCount = 0;
let autoPushInterval = 10;
let lastPushIndex = 0;
let isProcessingStartScraping = false;
let processingProfileIndex = -1;
let currentTabListener = null;
let maxScrapePerDay;
let dailyScrapeCount;
let lastScrapeDate = new Date().toDateString();

// FIXED: Add operation lock to prevent race conditions
let operationLock = false;
let pauseRequested = false;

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
    return Date.now() < (expiryTime - 300000);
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

// FIXED: Improved message handler with operation locking
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    console.log(`📨 Message received: ${request.action}, current state: ${scrapingState}, lock: ${operationLock}`);

    if (request.action === "pageReady") {
        // FIXED: Ignore pageReady if paused or operation locked
        if (isPaused || pauseRequested || operationLock) {
            console.log("📨 Ignoring pageReady - paused or locked");
            sendResponse({ status: "ignored" });
            return true;
        }

        if (pageReadinessTimeout) {
            clearTimeout(pageReadinessTimeout);
            pageReadinessTimeout = null;
        }

        if (isLinkedIn404Page(request.url)) {
            handlePageLoadError("Profile not found (404)");
            sendResponse({ status: "404_detected" });
            return true;
        }

        if (request.hasContent) {
            initiateProfileScraping();
        } else {
            handlePageLoadError("No LinkedIn content detected");
        }

        sendResponse({ status: "acknowledged" });
        return true;
    }
    else if (request.action === "pauseScraping") {
        console.log("⏸️ Pause scraping requested");

        pauseRequested = true;
        isPaused = true;
        isScrapingActive = false;
        scrapingState = "paused";

        cleanupAllOperations();

        chrome.runtime.sendMessage({
            action: "scrapingStopped",
            completed: currentProfileIndex,
            total: totalProfiles,
            state: "paused",
            recordsSinceLastPush: scrapingResults.length - lastPushIndex
        }).catch(err => console.warn("Could not send pause update:", err));

        // Persist state asynchronously then send response
        persistBackgroundState().then(() => {
            sendResponse({ status: "paused", completed: currentProfileIndex });
        }).catch(err => {
            console.warn("Could not persist state:", err);
            sendResponse({ status: "paused", completed: currentProfileIndex });
        });

        return true; // Keep message channel open for async response
    }
    else if (request.action === "resumeScraping") {
        console.log("▶️ Resume scraping requested");

        if (scrapingState !== "paused" && scrapingState !== "auto-paused") {
            sendResponse({ status: "error", message: "No paused session to resume" });
            return true;
        }

        if (currentProfileIndex >= totalProfiles) {
            sendResponse({ status: "error", message: "All profiles already completed" });
            return true;
        }

        pauseRequested = false;
        operationLock = false;

        if (isInAutoPause && autoPauseTimeout) {
            clearTimeout(autoPauseTimeout);
            autoPauseTimeout = null;
            isInAutoPause = false;
            chrome.storage.local.remove(['autoPauseState']).catch(err =>
                console.warn("⚠️ Could not clear auto-pause state during resume:", err)
            );
            currentProfileIndex++;
        }

        if (currentProfileIndex >= totalProfiles) {
            finalizeScraping();
            sendResponse({ status: "completed", message: "All profiles completed" });
            return true;
        }

        // NEW: Get the current active tab instead of using stale activeTabId
        chrome.tabs.query({ active: true, currentWindow: true })
            .then(tabs => {
                if (tabs.length === 0) {
                    throw new Error("No active tab found");
                }

                // Update to current active tab
                activeTabId = tabs[0].id;
                console.log("✅ Using current active tab:", activeTabId);

                isScrapingActive = true;
                isPaused = false;
                scrapingState = "scraping";

                chrome.runtime.sendMessage({
                    action: "scrapingResumed",
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    recordsSinceLastPush: scrapingResults.length - lastPushIndex
                }).catch(err => console.warn("Could not send resume update:", err));

                setTimeout(() => scrapeNextProfile(), 1000);
                sendResponse({ status: "resumed", currentIndex: currentProfileIndex });
            })
            .catch(error => {
                console.error("❌ Failed to get active tab:", error);
                sendResponse({ status: "error", message: "Could not find active tab" });
            });

        return true;
    }
    else if (request.action === "startScraping") {
        if (isProcessingStartScraping || operationLock) {
            console.warn("⚠️ Already processing startScraping or locked");
            sendResponse({ status: "processing", message: "Already processing start request" });
            return true;
        }

        if (isScrapingActive && scrapingState === "scraping" && !isPaused) {
            console.warn("⚠️ Scraping already in progress");
            sendResponse({ status: "already_running", message: "Scraping already in progress" });
            return true;
        }

        isProcessingStartScraping = true;
        operationLock = true;

        const processStartScraping = async () => {
            try {
                profileUrls = request.urls || [];
                if (!profileUrls.length) {
                    console.error("❌ No URLs provided");
                    isProcessingStartScraping = false;
                    operationLock = false;
                    return { status: "error", message: "No URLs provided" };
                }

                // Simply use the provided tab ID from popup
                activeTabId = request.tabId;
                if (!activeTabId) {
                    console.error("❌ No tab ID provided");
                    isProcessingStartScraping = false;
                    operationLock = false;
                    return { status: "error", message: "No tab ID provided" };
                }

                // Validate the provided tab exists
                try {
                    await chrome.tabs.get(activeTabId);
                    console.log("✅ Using provided tab:", activeTabId);
                } catch (error) {
                    console.error("❌ Provided tab is invalid:", error);
                    isProcessingStartScraping = false;
                    operationLock = false;
                    return { status: "error", message: "Invalid tab ID provided" };
                }

                const wasResuming = scrapingState === "paused" && currentProfileIndex > 0 && profileUrls.length > 0;
                const isStartingFresh = !wasResuming;

                if (isStartingFresh) {
                    scrapingResults = [];
                    currentProfileIndex = 0;
                    lastPushIndex = 0;
                    totalProfiles = profileUrls.length;
                    recordsScrapedSinceLastAutoPause = 0;
                }

                pauseRequested = false;
                isScrapingActive = true;
                isPaused = false;
                scrapingState = "scraping";
                isProcessingStartScraping = false;
                operationLock = false;

                if (currentProfileIndex >= profileUrls.length) {
                    console.error("❌ Current index exceeds URL array length");
                    return { status: "error", message: "Invalid profile index" };
                }

                setTimeout(() => scrapeNextProfile(), 100);

                return {
                    status: "started",
                    resuming: wasResuming,
                    currentIndex: currentProfileIndex,
                    totalProfiles: totalProfiles
                };

            } catch (error) {
                console.error("❌ Error in startScraping:", error);
                isProcessingStartScraping = false;
                operationLock = false;
                return { status: "error", message: error.message };
            }
        };

        processStartScraping().then(result => {
            console.log("✅ Start scraping result:", result);
        }).catch(error => {
            console.error("❌ Start scraping error:", error);
        });

        sendResponse({
            status: "started",
            message: "Scraping request received and processing",
            totalProfiles: request.urls ? request.urls.length : 0
        });

        return true;
    }
    else if (request.action === "profileScraped") {
        // FIXED: Ignore profile results if paused
        if (isPaused || pauseRequested) {
            console.log("📨 Ignoring profileScraped - paused");
            sendResponse({ status: "ignored" });
            return true;
        }

        handleProfileResult(request.profile, request.url);
        sendResponse({ status: "received" });
        return true;
    }
    else if (request.action === "cancelAutoPause") {
        console.log("🚫 Cancel auto-pause requested");

        if (isInAutoPause) {
            if (autoPauseTimeout) {
                clearTimeout(autoPauseTimeout);
                autoPauseTimeout = null;
            }

            isInAutoPause = false;
            chrome.storage.local.remove(['autoPauseState']).catch(err =>
                console.warn("⚠️ Could not clear auto-pause state:", err)
            );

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
                    }).catch(err => console.warn("⚠️ Could not send auto-pause cancellation:", err));

                    setTimeout(() => {
                        try {
                            scrapeNextProfile();
                        } catch (error) {
                            console.error("❌ Error continuing after cancel:", error);
                            handlePageLoadError("Error after auto-pause cancellation");
                        }
                    }, 1000);
                } else {
                    finalizeScraping();
                }
            } else {
                finalizeScraping();
            }

            sendResponse({ status: "cancelled" });
        } else {
            sendResponse({ status: "not_in_auto_pause" });
        }
        return true;
    }
    else if (request.action === "getScrapeStatus") {
        if (isInAutoPause && autoPauseTimeout) {
            chrome.storage.local.get(['autoPauseState']).then(result => {
                let autoPauseTimeRemaining = 0;
                if (result.autoPauseState) {
                    const elapsed = Date.now() - result.autoPauseState.pauseStartTime;
                    autoPauseTimeRemaining = Math.max(0, Math.floor((result.autoPauseState.restTime - elapsed) / 1000));
                }
                sendResponse({
                    status: scrapingState,
                    isActive: isScrapingActive,
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    isPaused: isPaused,
                    isInAutoPause: isInAutoPause,
                    autoPauseTimeRemaining: autoPauseTimeRemaining,
                    resultsCount: scrapingResults.length  // ADD THIS LINE
                });
            }).catch(err => {
                console.warn("Could not get auto-pause time remaining:", err);
                sendResponse({
                    status: scrapingState,
                    isActive: isScrapingActive,
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    isPaused: isPaused,
                    isInAutoPause: isInAutoPause,
                    autoPauseTimeRemaining: 0,
                    resultsCount: scrapingResults.length  // ADD THIS LINE
                });
            });
        } else {
            sendResponse({
                status: scrapingState,
                isActive: isScrapingActive,
                currentIndex: currentProfileIndex,
                total: totalProfiles,
                isPaused: isPaused,
                isInAutoPause: isInAutoPause,
                autoPauseTimeRemaining: 0,  // CHANGE FROM autoPauseTimeRemaining TO 0
                resultsCount: scrapingResults.length
            });
        }
        return true;
    }
    else if (request.action === "getScrapingResults") {
        sendResponse({
            results: scrapingResults,
            count: scrapingResults.length,
            isActive: isScrapingActive,
            currentIndex: currentProfileIndex,
            total: totalProfiles,
            state: scrapingState,
            recordsSinceLastPush: scrapingResults.length - lastPushIndex,
            lastPushIndex: lastPushIndex
        });
        return true;
    }
    else if (request.action === "pushToSheets") {
        const previousState = scrapingState;

        pushDataToSheets()
            .then(() => {
                lastPushIndex = scrapingResults.length;
                sendResponse({ success: true });
                chrome.runtime.sendMessage({
                    action: "pushCompleted",
                    preservedState: previousState,
                    resultCount: scrapingResults.length,
                    recordsSinceLastPush: 0
                }).catch(err => console.warn("Could not send push completion:", err));
            })
            .catch(err => {
                console.error("❌ Push failed:", err);
                sendResponse({ success: false, error: err.message });
            });
        return true;
    }
    else if (request.action === "setAutoPushInterval") {
        autoPushInterval = request.interval || 10;
        sendResponse({ status: "success", interval: autoPushInterval });
        return true;
    }
    else if (request.action === "setMaxScrapePerDay") {
        maxScrapePerDay = request.maxLimit || 100;
        chrome.storage.local.set({ maxScrapePerDay: maxScrapePerDay })
            .then(() => {
                sendResponse({ status: "success", maxLimit: maxScrapePerDay });
            })
            .catch(err => {
                console.error("❌ Failed to save max scrape limit:", err);
                sendResponse({ status: "error", message: err.message });
            });
        return true;  // Keep message channel open for async response
    }
    else if (request.action === "getAccessToken") {
        getAccessToken()
            .then(token => {
                sendResponse({ token: token });
            })
            .catch(err => {
                console.error("Failed to get access token:", err);
                sendResponse({ token: null, error: err.message });
            });
        return true;  // Keep message channel open
    }
});

// NEW: Persist background state
async function persistBackgroundState() {
    try {
        const stateToSave = {
            scrapingResults: scrapingResults,
            currentProfileIndex: currentProfileIndex,
            totalProfiles: totalProfiles,
            profileUrls: profileUrls,
            scrapingState: scrapingState,
            isScrapingActive: isScrapingActive,
            isPaused: isPaused,
            lastPushIndex: lastPushIndex,
            activeTabId: activeTabId,
            lastPersistTime: Date.now()
        };

        await chrome.storage.local.set({ backgroundState: stateToSave });
        console.log("✅ Background state persisted");
    } catch (error) {
        console.warn("⚠️ Could not persist background state:", error);
    }
}

// NEW: Restore background state
async function restoreBackgroundState() {
    try {
        const stored = await chrome.storage.local.get(['backgroundState']);

        if (stored.backgroundState) {
            const state = stored.backgroundState;

            if (state.scrapingResults && Array.isArray(state.scrapingResults)) {
                scrapingResults = state.scrapingResults;
                console.log(`✅ Restored ${scrapingResults.length} scraping results`);
            }

            if (state.currentProfileIndex !== undefined) currentProfileIndex = state.currentProfileIndex;
            if (state.totalProfiles !== undefined) totalProfiles = state.totalProfiles;
            if (state.profileUrls && Array.isArray(state.profileUrls)) profileUrls = state.profileUrls;
            if (state.scrapingState) scrapingState = state.scrapingState;
            if (state.lastPushIndex !== undefined) lastPushIndex = state.lastPushIndex;
            if (state.activeTabId) activeTabId = state.activeTabId;

            console.log("✅ Background state restored");
        }
    } catch (error) {
        console.error("❌ Error restoring background state:", error);
    }
}

function getRandomInterval(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

function getRandomRestTime(minMinutes, maxMinutes) {
    const minutes = Math.random() * (maxMinutes - minMinutes) + minMinutes;
    return Math.floor(minutes * 60 * 1000); // Convert to milliseconds
}

function cleanupAllOperations() {
    console.log("🧹 Cleaning up all operations");

    // Clear all timeouts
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

    // Remove tab listeners
    if (currentTabListener) {
        chrome.tabs.onUpdated.removeListener(currentTabListener);
        currentTabListener = null;
    }

    // Reset processing flags
    processingProfileIndex = -1;
}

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

    console.log(`📊 Daily limit initialized: ${dailyScrapeCount}/${maxScrapePerDay}`);
}

// Call on startup
chrome.runtime.onStartup.addListener(initializeDailyLimit);
chrome.runtime.onInstalled.addListener(initializeDailyLimit);
initializeDailyLimit();

function getCurrentProfileUrl() {
    if (!profileUrls || !Array.isArray(profileUrls) || currentProfileIndex < 0 || currentProfileIndex >= profileUrls.length) {
        console.error("❌ Invalid URL access:", {
            profileUrlsExists: !!profileUrls,
            isArray: Array.isArray(profileUrls),
            currentProfileIndex: currentProfileIndex,
            profileUrlsLength: profileUrls?.length
        });
        return null;
    }

    const url = profileUrls[currentProfileIndex];
    if (!url || typeof url !== 'string') {
        console.error("❌ Invalid URL at index:", currentProfileIndex, url);
        return null;
    }

    return url.trim();
}

function isLinkedIn404Page(url) {
    return url.includes('/404/') || url.includes('linkedin.com/404') || url.endsWith('/404');
}

function scrapeNextProfile() {
    if (!isScrapingActive || isPaused || pauseRequested) {
        console.log("🛑 Scraping stopped - paused or not active");
        return;
    }

    if (currentProfileIndex >= profileUrls.length) {
        finalizeScraping();
        return;
    }

    currentRetryCount = 0;
    attemptProfileScraping();
}

function validateScrapingState() {
    const issues = [];

    if (!profileUrls || !Array.isArray(profileUrls)) {
        issues.push("profileUrls is not a valid array");
    }

    if (currentProfileIndex < 0) {
        issues.push("currentProfileIndex is negative");
    }

    if (profileUrls && currentProfileIndex >= profileUrls.length) {
        issues.push(`currentProfileIndex (${currentProfileIndex}) exceeds array length (${profileUrls.length})`);
    }

    if (!activeTabId) {
        issues.push("activeTabId is not set");
    }

    if (issues.length > 0) {
        console.error("❌ Scraping state validation failed:", issues);
        return false;
    }

    return true;
}

function attemptProfileScraping() {
    if (isPaused || pauseRequested || !isScrapingActive) {
        console.log("🛑 Attempt blocked - paused");
        return;
    }

    cleanupPageLoadListeners();

    if (!validateScrapingState()) {
        console.error("❌ Scraping state validation failed, stopping");
        finalizeScraping();
        return;
    }

    const url = getCurrentProfileUrl();
    if (!url) {
        console.error("❌ Cannot get valid URL, moving to next profile");
        currentProfileIndex++;
        if (currentProfileIndex < totalProfiles) {
            setTimeout(() => attemptProfileScraping(), 1000);
        } else {
            finalizeScraping();
        }
        return;
    }

    if (!url.includes('linkedin.com') || url.includes('/404')) {
        console.warn(`⚠️ Invalid LinkedIn URL format: ${url}`);
        handlePageLoadError("Invalid LinkedIn URL format");
        return;
    }

    console.log(`🔄 Attempting to scrape profile ${currentProfileIndex + 1}/${totalProfiles}: ${url.substring(0, 50)}...`);

    chrome.tabs.update(activeTabId, { url: url }, (tab) => {
        if (chrome.runtime.lastError) {
            console.error("❌ Failed to navigate tab:", chrome.runtime.lastError);
            handleNavigationError();
            return;
        }
        setupEnhancedPageLoadDetection();
    });
}

function setupEnhancedPageLoadDetection() {
    // FIXED: Don't set up listeners if paused
    if (isPaused || pauseRequested) {
        console.log("🛑 Skipping page load detection - paused");
        return;
    }

    cleanupPageLoadListeners();

    currentTabListener = (tabId, changeInfo, tab) => {
        // FIXED: Check pause state in listener
        if (isPaused || pauseRequested) {
            console.log("🛑 Tab listener ignoring update - paused");
            return;
        }

        if (tabId === activeTabId && changeInfo.status === "complete") {
            if (pageLoadTimeout) {
                clearTimeout(pageLoadTimeout);
                pageLoadTimeout = null;
            }
            setupContentReadinessTimeout(3000);
        }
    };

    chrome.tabs.onUpdated.addListener(currentTabListener);

    pageLoadTimeout = setTimeout(() => {
        if (isPaused || pauseRequested) {
            console.log("🛑 Page load timeout cancelled - paused");
            return;
        }

        console.warn("⚠️ Basic page load timeout (6s), checking if content script can work...");
        setupContentReadinessTimeout(2000);
    }, 6000);
}

function setupContentReadinessTimeout(timeout = 3000) {
    pageReadinessTimeout = setTimeout(() => {
        if (isPaused || pauseRequested) {
            console.log("🛑 Content readiness timeout cancelled - paused");
            return;
        }

        console.warn(`⚠️ Content script timeout after ${timeout / 1000}s, trying direct communication...`);
        attemptDirectScraping();
    }, timeout);
}

function attemptDirectScraping() {
    if (isPaused || pauseRequested) {
        console.log("🛑 Direct scraping cancelled - paused");
        return;
    }

    chrome.scripting.executeScript({
        target: { tabId: activeTabId },
        files: ['content.js']
    }).then(() => {
        setTimeout(async () => {
            if (isPaused || pauseRequested) {
                console.log("🛑 Content script communication cancelled - paused");
                return;
            }

            try {
                const response = await chrome.tabs.sendMessage(activeTabId, { action: "scrapeProfile" });
                console.log("✅ Content script responded:", response);
            } catch (error) {
                console.error("❌ Content script communication failed:", error);
                if (!isPaused && !pauseRequested) {
                    handlePageLoadError("Content script not responding");
                }
            }
        }, 1000);
    }).catch((error) => {
        if (!isPaused && !pauseRequested) {
            console.warn("⚠️ Script injection failed:", error);
            handlePageLoadError("Script injection failed");
        }
    });
}

async function initiateProfileScraping() {
    if (isPaused || pauseRequested) {
        console.log("🛑 Profile scraping cancelled - paused");
        return;
    }

    cleanupPageLoadListeners();

    // Increased delay for LinkedIn SPA to settle
    setTimeout(async () => {
        if (isPaused || pauseRequested) {
            console.log("🛑 Scraping initiation cancelled - paused");
            return;
        }

        try {
            if (!activeTabId) {
                throw new Error("No active tab ID available");
            }

            // Validate tab exists and is fully loaded
            const tab = await chrome.tabs.get(activeTabId);
            if (!tab) {
                throw new Error("Tab no longer exists");
            }

            if (tab.status !== 'complete') {
                console.log("⏳ Tab still loading, waiting...");
                await new Promise(resolve => setTimeout(resolve, 1500));
            }

            // Ping content script with retry logic
            let scriptReady = false;
            let pingAttempts = 0;
            const maxPingAttempts = 3;

            while (!scriptReady && pingAttempts < maxPingAttempts) {
                try {
                    const pingResponse = await Promise.race([
                        chrome.tabs.sendMessage(activeTabId, { action: "ping" }),
                        new Promise((_, reject) =>
                            setTimeout(() => reject(new Error('Ping timeout')), 2000)
                        )
                    ]);

                    scriptReady = pingResponse && pingResponse.status === "ready";
                    if (scriptReady) {
                        console.log(`✅ Content script ready (attempt ${pingAttempts + 1})`);
                        break;
                    }
                } catch (pingError) {
                    pingAttempts++;
                    console.log(`⚠️ Ping attempt ${pingAttempts}/${maxPingAttempts} failed:`, pingError.message);

                    if (pingAttempts < maxPingAttempts) {
                        await new Promise(resolve => setTimeout(resolve, 1000));
                    }
                }
            }

            // If ping failed, reinject content script
            if (!scriptReady) {
                console.log("📌 Content script not responding, reinjecting...");

                try {
                    await chrome.scripting.executeScript({
                        target: { tabId: activeTabId },
                        files: ['content.js']
                    });

                    console.log("✅ Content script injected");

                    // Wait for injection to complete and script to initialize
                    await new Promise(resolve => setTimeout(resolve, 2000));

                    // Verify injection worked
                    try {
                        const verifyPing = await chrome.tabs.sendMessage(activeTabId, { action: "ping" });
                        if (!verifyPing || verifyPing.status !== "ready") {
                            throw new Error("Content script still not ready after injection");
                        }
                        console.log("✅ Content script verified after injection");
                    } catch (verifyError) {
                        throw new Error(`Content script verification failed: ${verifyError.message}`);
                    }

                } catch (injectError) {
                    console.error("❌ Script injection failed:", injectError);
                    throw new Error(`Failed to inject content script: ${injectError.message}`);
                }
            }

            // Now send the scrape command with timeout
            console.log("📤 Sending scrapeProfile command...");

            const scrapeResponse = await Promise.race([
                chrome.tabs.sendMessage(activeTabId, { action: "scrapeProfile" }),
                new Promise((_, reject) =>
                    setTimeout(() => reject(new Error('Scrape command timeout')), 10000) // Increased to 10s for safety
                )
            ]);

            // ✅ Just check that we got ANY response
            if (scrapeResponse && scrapeResponse.status === "scraping_started") {
                console.log("✅ Content script acknowledged scrape command");
            } else if (scrapeResponse && scrapeResponse.status === "already_processing") {
                console.log("⚠️ Content script already processing");
            } else {
                console.log("✅ Profile scraping initiated:", scrapeResponse);
            }

        } catch (error) {
            console.error("❌ Failed to send scrape command:", error);

            if (!isPaused && !pauseRequested) {
                if (error.message.includes("Could not establish connection") ||
                    error.message.includes("No tab with id") ||
                    error.message.includes("Tab no longer exists")) {
                    handlePageLoadError("Tab no longer available");
                } else if (error.message.includes("The message port closed") ||
                    error.message.includes("Content script not ready") ||
                    error.message.includes("Ping timeout")) {
                    // Special handling for communication failures
                    if (currentRetryCount < maxRetries) {
                        console.log(`🔄 Communication failed, will retry profile (${currentRetryCount + 1}/${maxRetries})`);
                        handlePageLoadError("Content script communication failed");
                    } else {
                        console.error("❌ Max retries reached for content script communication");
                        handlePageLoadError("Content script repeatedly unresponsive");
                    }
                } else {
                    handlePageLoadError(`Scraping failed: ${error.message}`);
                }
            }
        }
    }, 2000); // Increased from 500ms to 2000ms
}

function handlePageLoadError(errorReason) {
    // FIXED: Don't process errors if paused
    if (isPaused || pauseRequested) {
        console.log("🛑 Page load error handling cancelled - paused");
        return;
    }

    console.error(`❌ Page load error: ${errorReason}`);

    const url = getCurrentProfileUrl();

    if (!url) {
        console.error("❌ Cannot get current profile URL, stopping scraping");
        finalizeScraping();
        return;
    }

    if (errorReason.includes("Profile not found (404)") || errorReason.includes("404")) {
        currentProfileIndex++;
        processingProfileIndex = -1;

        chrome.runtime.sendMessage({
            action: "scrapingProgress",
            currentIndex: currentProfileIndex,
            total: totalProfiles,
            currentUrl: url,
            profile: null,
            recordsSinceLastPush: scrapingResults.length - lastPushIndex,
            validRecordsCount: scrapingResults.length,
            profileStatus: 'skipped_404'
        }).catch(err => console.warn("⚠️ Could not send progress update:", err));

        cleanupPageLoadListeners();
        continueToNextProfile();
        return;
    }

    if (currentRetryCount < maxRetries) {
        currentRetryCount++;
        console.log(`🔄 Retrying profile ${currentProfileIndex + 1}, attempt ${currentRetryCount}/${maxRetries}`);

        cleanupPageLoadListeners();
        setTimeout(() => {
            attemptProfileScraping();
        }, 2000);
        return;
    }

    console.error(`❌ Max retries exceeded for profile ${currentProfileIndex + 1}`);

    const errorProfile = {
        "Name": `ERROR: ${errorReason}`,
        "Designation": "",
        "Current Position": "",
        "Location": "",
        "City": "",
        "State": "",
        "Country": "",
        "Experience": "",
        "Education": "",
        "About": "",
        "Profile Url": url
    };

    cleanupPageLoadListeners();
    handleProfileResult(errorProfile, url);
}

function continueToNextProfile() {

    if (currentProfileIndex < totalProfiles && isScrapingActive && !isPaused && !pauseRequested) {
        const delay = Math.random() * 1000 + 1500;
        setTimeout(scrapeNextProfile, delay);
    } else {
        finalizeScraping();
    }
}

function handleNavigationError() {
    console.error("❌ Navigation failed");
    if (!isPaused && !pauseRequested) {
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
    // FIXED: Ignore results if paused
    if (isPaused || pauseRequested) {
        console.log("🛑 Profile result ignored - paused");
        return;
    }

    if (processingProfileIndex === currentProfileIndex) {
        return;
    }

    processingProfileIndex = currentProfileIndex;

    if (!url) {
        url = getCurrentProfileUrl() || "Unknown URL";
    }

    const is404Error = profile.Name && profile.Name.includes('Profile not found (404)');
    const hasValidData = profile.Name &&
        profile.Name.trim() &&
        !profile.Name.startsWith('ERROR:') &&
        profile.Name !== 'Unknown' &&
        profile.Name.length > 1 &&
        !is404Error;

    if (is404Error || isLinkedIn404Page(url)) {
        currentProfileIndex++;
        processingProfileIndex = -1;

        chrome.runtime.sendMessage({
            action: "scrapingProgress",
            currentIndex: currentProfileIndex,
            total: totalProfiles,
            currentUrl: url,
            profile: null,
            recordsSinceLastPush: scrapingResults.length - lastPushIndex,
            validRecordsCount: scrapingResults.length,
            profileStatus: 'skipped_404'
        }).catch(err => console.warn("Could not send progress update:", err));

        continueToNextProfile();
        return;
    }

    if (hasValidData) {
        scrapingResults.push(profile);
        recordsScrapedSinceLastAutoPause++;
        await persistBackgroundState();
    }

    const recordsSinceLastPush = scrapingResults.length - lastPushIndex;

    if (autoPauseEnabled && hasValidData && recordsScrapedSinceLastAutoPause >= autoPauseInterval && !isInAutoPause) {
        console.log(`Triggering auto-pause after ${recordsScrapedSinceLastAutoPause} records`);
        recordsScrapedSinceLastAutoPause = 0;
        triggerAutoPause();
        return;
    }

    currentProfileIndex++;
    processingProfileIndex = -1;
    // After: currentProfileIndex++;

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
        }).catch(err => console.warn("Could not send daily count update:", err));

        // Stop if limit reached
        if (dailyScrapeCount >= maxScrapePerDay) {
            console.log(`🛑 Daily limit of ${maxScrapePerDay} reached`);
            chrome.runtime.sendMessage({
                action: "dailyLimitReached",
                count: dailyScrapeCount,
                maxLimit: maxScrapePerDay
            }).catch(err => console.warn("Could not send limit reached message:", err));

            finalizeScraping();
            return;
        }
    }

    if (hasValidData && recordsSinceLastPush >= autoPushInterval) {
        chrome.runtime.sendMessage({
            action: "autoPushStarted",
            currentIndex: currentProfileIndex,
            total: totalProfiles,
            recordCount: scrapingResults.length
        }).catch(err => console.warn("Could not send auto-push notification:", err));

        pushDataToSheets()
            .then(() => {
                lastPushIndex = scrapingResults.length;
                chrome.runtime.sendMessage({
                    action: "autoPushCompleted",
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    recordCount: scrapingResults.length
                }).catch(err => console.warn("Could not send auto-push completion:", err));

                continueToNextProfile();
            })
            .catch(error => {
                console.error("Auto-push failed:", error);
                chrome.runtime.sendMessage({
                    action: "autoPushError",
                    error: error.message,
                    currentIndex: currentProfileIndex,
                    total: totalProfiles
                }).catch(err => console.warn("Could not send auto-push error:", err));

                continueToNextProfile();
            });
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
        }).catch(err => console.warn("Could not send progress update:", err));

        continueToNextProfile();
    }
}

async function triggerAutoPause() {
    if (isInAutoPause) return;

    console.log(`Triggering auto-pause at profile ${currentProfileIndex + 1}/${totalProfiles}`);

    isInAutoPause = true;
    isScrapingActive = false;
    scrapingState = "auto-paused";

    // Store current rest time before generating new random values
    const currentRestTime = autoPauseRestTime;

    try {
        const stateToStore = {
            isInAutoPause: true,
            pauseStartTime: Date.now(),
            restTime: currentRestTime, // Use current rest time, not the new random one
            currentIndex: currentProfileIndex,
            totalProfiles: totalProfiles,
            recordsScrapedSinceLastAutoPause: recordsScrapedSinceLastAutoPause,
            profileUrls: profileUrls,
            activeTabId: activeTabId,
            lastPushIndex: lastPushIndex,
            scrapingResultsCount: scrapingResults.length,
            autoPushInterval: autoPushInterval
        };

        try {
            stateToStore.scrapingResults = scrapingResults;
            await chrome.storage.local.set({ autoPauseState: stateToStore });
            console.log(`Stored complete auto-pause state with ${scrapingResults.length} results`);
        } catch (storageError) {
            console.warn("Storage failed, likely quota exceeded:", storageError);
            delete stateToStore.scrapingResults;
            await chrome.storage.local.set({ autoPauseState: stateToStore });
            console.log(`Stored minimal state, keeping ${scrapingResults.length} results in memory`);
        }
    } catch (error) {
        console.error("Failed to store auto-pause state:", error);
    }

    autoPauseInterval = getRandomInterval(5, 10);
    autoPauseRestTime = getRandomRestTime(5, 10);
    console.log(`Next auto-pause will be after ${autoPauseInterval} profiles with ${Math.floor(autoPauseRestTime / 60000)} minutes rest`);

    chrome.runtime.sendMessage({
        action: "autoPauseStarted",
        currentIndex: currentProfileIndex + 1,
        total: totalProfiles,
        restTime: currentRestTime, // Send the actual rest time being used
        recordsProcessed: recordsScrapedSinceLastAutoPause
    }).catch(err => console.warn("Could not send auto-pause start notification:", err));

    autoPauseTimeout = setTimeout(() => {
        resumeFromAutoPause();
    }, currentRestTime); // Use current rest time, not the new random one
}

async function resumeFromAutoPause() {
    if (!isInAutoPause) {
        console.log("Not in auto-pause, ignoring resume call");
        return;
    }

    try {
        console.log(`Auto-pause timer completed, resuming from profile ${currentProfileIndex + 1}/${totalProfiles}`);

        if (autoPauseTimeout) {
            clearTimeout(autoPauseTimeout);
            autoPauseTimeout = null;
        }

        if (!profileUrls || profileUrls.length === 0) {
            console.error("Cannot resume: missing profile URLs");
            finalizeScraping();
            return;
        }

        currentProfileIndex++;

        if (currentProfileIndex >= totalProfiles) {
            console.log("All profiles completed during auto-pause");
            await chrome.storage.local.remove(['autoPauseState']);
            finalizeScraping();
            return;
        }

        let tabIsValid = false;
        if (activeTabId) {
            try {
                const tab = await chrome.tabs.get(activeTabId);
                tabIsValid = !!tab;
            } catch (tabError) {
                console.error("Active tab no longer exists:", tabError);
                activeTabId = null;
            }
        }

        if (!tabIsValid) {
            console.error("No valid tab available for resume");
            await chrome.storage.local.remove(['autoPauseState']);
            finalizeScraping();
            return;
        }

        const recordsSinceLastPush = scrapingResults.length - lastPushIndex;

        if (recordsSinceLastPush >= autoPushInterval) {
            console.log(`🔄 Auto-resume detected pending auto-push: ${recordsSinceLastPush} records waiting`);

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
            }).catch(err => console.warn("Could not send resume auto-push notification:", err));

            try {
                await pushDataToSheets();
                lastPushIndex = scrapingResults.length;

                chrome.runtime.sendMessage({
                    action: "autoPushCompleted",
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    recordCount: scrapingResults.length,
                    isResumeAutoPush: true
                }).catch(err => console.warn("Could not send resume auto-push completion:", err));

                isScrapingActive = true;
                scrapingState = "scraping";

                chrome.runtime.sendMessage({
                    action: "autoPauseEnded",
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    recordsSinceLastPush: 0,
                    naturalResume: true
                }).catch(err => console.warn("Could not send auto-pause end notification:", err));

                setTimeout(() => {
                    try {
                        if (isScrapingActive && currentProfileIndex < totalProfiles) {
                            console.log(`Resuming scraping at profile ${currentProfileIndex + 1}/${totalProfiles} after auto-push`);
                            scrapeNextProfile();
                        } else {
                            finalizeScraping();
                        }
                    } catch (error) {
                        console.error("Error resuming after auto-push:", error);
                        handlePageLoadError("Resume from auto-pause failed");
                    }
                }, 2000);

            } catch (pushError) {
                console.error("❌ Resume auto-push failed:", pushError);

                chrome.runtime.sendMessage({
                    action: "autoPushError",
                    error: pushError.message,
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    isResumeAutoPush: true
                }).catch(err => console.warn("Could not send resume auto-push error:", err));

                isScrapingActive = true;
                scrapingState = "scraping";

                chrome.runtime.sendMessage({
                    action: "autoPauseEnded",
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    recordsSinceLastPush: recordsSinceLastPush,
                    naturalResume: true
                }).catch(err => console.warn("Could not send auto-pause end notification:", err));

                setTimeout(() => {
                    try {
                        scrapeNextProfile();
                    } catch (error) {
                        console.error("Error resuming after push failure:", error);
                        handlePageLoadError("Resume from auto-pause failed");
                    }
                }, 2000);
            }

        } else {
            console.log(`🔄 Auto-resume with no pending push: ${recordsSinceLastPush} records`);

            isInAutoPause = false;
            isScrapingActive = true;
            scrapingState = "scraping";

            await chrome.storage.local.remove(['autoPauseState']);

            try {
                await chrome.runtime.sendMessage({
                    action: "autoPauseEnded",
                    currentIndex: currentProfileIndex,
                    total: totalProfiles,
                    recordsSinceLastPush: recordsSinceLastPush,
                    naturalResume: true
                });
            } catch (err) {
                console.warn("Could not send auto-pause end notification:", err);
            }

            setTimeout(() => {
                try {
                    if (isScrapingActive && currentProfileIndex < totalProfiles) {
                        console.log(`Resuming scraping at profile ${currentProfileIndex + 1}/${totalProfiles}`);
                        scrapeNextProfile();
                    } else {
                        finalizeScraping();
                    }
                } catch (error) {
                    console.error("Error resuming from auto-pause:", error);
                    handlePageLoadError("Resume from auto-pause failed");
                }
            }, 2000);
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

function stopScraping() {
    if (autoPauseTimeout) {
        clearTimeout(autoPauseTimeout);
        autoPauseTimeout = null;
    }
    isInAutoPause = false;
    recordsScrapedSinceLastAutoPause = 0;
    isScrapingActive = false;
    finalizeScraping();
}

async function finalizeScraping() {
    isScrapingActive = false;
    isPaused = false;
    scrapingState = "completed";

    cleanupAllOperations();

    const remainingRecords = scrapingResults.length - lastPushIndex;

    if (remainingRecords > 0) {
        chrome.runtime.sendMessage({
            action: "autoPushStarted",
            currentIndex: currentProfileIndex,
            total: totalProfiles,
            recordCount: remainingRecords,
            isFinalPush: true
        }).catch(err => console.warn("⚠️ Could not send final auto-push start notification:", err));

        try {
            await pushDataToSheets();
            lastPushIndex = scrapingResults.length;

            chrome.runtime.sendMessage({
                action: "autoPushCompleted",
                currentIndex: currentProfileIndex,
                total: totalProfiles,
                recordCount: scrapingResults.length,
                isFinalPush: true
            }).catch(err => console.warn("⚠️ Could not send final auto-push completion:", err));

        } catch (error) {
            console.error("❌ Final auto-push failed:", error);
            chrome.runtime.sendMessage({
                action: "autoPushError",
                error: error.message,
                isFinalPush: true,
                currentIndex: currentProfileIndex,
                total: totalProfiles
            }).catch(err => console.warn("Could not send final auto-push error:", err));
        }
    }

    chrome.runtime.sendMessage({
        action: "scrapingCompleted",
        total: scrapingResults.length,
        results: scrapingResults,
        state: "completed",
        recordsSinceLastPush: 0
    }).catch(err => console.warn("Could not send completion message:", err));
    await persistBackgroundState();
}

async function pushDataToSheets() {
    if (scrapingResults.length === 0) {
        throw new Error("No scraped data to push");
    }

    console.log(`Starting push with ${scrapingResults.length} results`);

    try {
        const token = await getAccessToken();
        if (!token) {
            throw new Error("Failed to get access token");
        }

        const { sheetId, gid } = await new Promise(resolve =>
            chrome.storage.local.get(["sheetId", "gid"], resolve)
        );

        if (!sheetId || !gid) {
            throw new Error("Missing sheet ID or GID in storage");
        }

        console.log(`Using sheetId: ${sheetId}, gid: ${gid}`);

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
            throw new Error("No data found in the sheet");
        }

        let headerRow = rows[0];
        console.log(`Current headers: ${headerRow.join(', ')}`);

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

        const missingColumns = requiredColumns.filter(col => !headerRow.includes(col));

        if (missingColumns.length > 0) {
            console.log(`Adding ${missingColumns.length} missing columns: ${missingColumns.join(', ')}`);

            headerRow = [...headerRow, ...missingColumns];

            const headerRange = `'${workingSheetName}'!A1:${columnToLetter(headerRow.length)}1`;
            await updateSheet(sheetId, headerRange, [headerRow]);

            console.log(`Header updated with new columns`);

            await new Promise(resolve => setTimeout(resolve, 1000));
        } else {
            console.log(`All required columns already exist`);
        }

        const urlIndex = headerRow.indexOf("Person - LinkedIn");
        if (urlIndex === -1) {
            throw new Error("'Person - LinkedIn' column not found in sheet headers");
        }

        console.log(`LinkedIn URL column at index: ${urlIndex}`);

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
        let processedProfiles = 0;

        console.log(`Processing ${scrapingResults.length} scraped profiles...`);

        for (const profile of scrapingResults) {
            processedProfiles++;
            console.log(`Processing profile ${processedProfiles}: ${profile["Profile Url"]}`);

            if (!profile["Profile Url"]) {
                console.warn(`Profile ${processedProfiles} has no URL, skipping`);
                continue;
            }

            const normalizeUrl = (url) => {
                if (!url) return "";
                return url.toString().trim()
                    .replace(/\/$/, "")
                    .replace(/^https?:\/\//, "")
                    .toLowerCase();
            };

            const profileUrl = normalizeUrl(profile["Profile Url"]);

            const matchIndex = rows.findIndex((r, i) => {
                if (i === 0) return false;
                if (!r[urlIndex]) return false;
                return normalizeUrl(r[urlIndex]) === profileUrl;
            });

            if (matchIndex === -1) {
                console.warn(`No matching row found for URL: ${profile["Profile Url"]}`);
                continue;
            }

            let currentRow = [...rows[matchIndex]];

            while (currentRow.length < headerRow.length) {
                currentRow.push("");
            }

            let updatesCount = 0;
            const updatedFields = [];

            headerRow.forEach((header, colIndex) => {
                if (requiredColumns.includes(header)) {
                    const scrapedDataKey = Object.keys(fieldMapping).find(key => fieldMapping[key] === header);

                    if (scrapedDataKey && profile[scrapedDataKey]) {
                        const newValue = profile[scrapedDataKey];
                        const currentValue = currentRow[colIndex] || "";

                        if (currentValue !== newValue && newValue.trim() &&
                            !newValue.startsWith("ERROR:") && newValue !== "Unknown") {
                            currentRow[colIndex] = newValue;
                            updatesCount++;
                            updatedFields.push(header);
                        }
                    }
                }
            });

            if (updatesCount > 0) {
                console.log(`Updating ${updatesCount} fields for row ${matchIndex}`);

                try {
                    const lastCol = columnToLetter(currentRow.length);
                    const updateRange = `'${workingSheetName}'!A${matchIndex + 1}:${lastCol}${matchIndex + 1}`;

                    await updateSheet(sheetId, updateRange, [currentRow]);
                    updatedCount++;

                    await new Promise(resolve => setTimeout(resolve, 500));
                } catch (updateError) {
                    console.error(`Failed to update row ${matchIndex + 1}:`, updateError);
                    throw updateError;
                }
            }
        }

        console.log(`Push completed. Updated ${updatedCount} rows out of ${processedProfiles} processed profiles`);
        await persistBackgroundState();
    } catch (error) {
        console.error("Error in push to sheets:", error);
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
        console.error("❌ Sheet update failed:", response.status, errText);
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
            console.log("Recovering interrupted auto-pause state");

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
            if (pauseState.scrapingResults) scrapingResults = pauseState.scrapingResults;

            if (currentProfileIndex >= totalProfiles) {
                console.log("Auto-pause recovery: All profiles completed, finalizing");
                await chrome.storage.local.remove(['autoPauseState']);
                finalizeScraping();
                return;
            }

            if (remaining > 1000) {
                console.log(`Resuming auto-pause timer with ${Math.floor(remaining / 1000)}s remaining`);
                autoPauseTimeout = setTimeout(() => {
                    resumeFromAutoPause();
                }, remaining);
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

setInterval(async () => {
    try {
        if (isInAutoPause && !autoPauseTimeout) {
            console.error("❌ Auto-pause state inconsistent - missing timeout, attempting recovery");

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
                console.warn("⚠️ No stored auto-pause state found, resuming scraping");
                isInAutoPause = false;
                if (currentProfileIndex < totalProfiles && profileUrls.length > 0) {
                    isScrapingActive = true;
                    scrapingState = "scraping";
                    scrapeNextProfile();
                }
            }
        }
        else if (isInAutoPause && autoPauseTimeout) {
            const stored = await chrome.storage.local.get(['autoPauseState']);
            if (stored.autoPauseState) {
                const elapsed = Date.now() - stored.autoPauseState.pauseStartTime;
                if (elapsed >= stored.autoPauseState.restTime + 10000) {
                    console.warn("⚠️ Auto-pause timeout stuck, forcing resume");
                    clearTimeout(autoPauseTimeout);
                    autoPauseTimeout = null;
                    resumeFromAutoPause();
                }
            }
        }
    } catch (error) {
        console.error("❌ Error in heartbeat:", error);
    }
}, 10000);

chrome.runtime.onStartup.addListener(() => {
    restoreBackgroundState();
    initializeDailyLimit();
    recoverAutoPauseState(); // ADD THIS LINE
});

chrome.runtime.onInstalled.addListener(() => {
    restoreBackgroundState();
    initializeDailyLimit();
    recoverAutoPauseState(); // ADD THIS LINE
});

restoreBackgroundState();
recoverAutoPauseState(); // ADD THIS LINE