let currentSheetData = null;
let currentScrapingState = "idle";
let autoPauseCountdown = null;
let maxScrapePerDay = 100;
let currentDailyScrapeCount = 0;
let syncInterval = null;

// Single source of truth: always query background for state
async function syncStateFromBackground() {
    try {
        const statusResponse = await chrome.runtime.sendMessage({ action: "getScrapeStatus" });

        if (!statusResponse) {
            console.error("Failed to get status from background");
            return false;
        }

        currentScrapingState = statusResponse.status;

        // Update UI based on background's state
        updateButtonStates(currentScrapingState);

        // Get actual results for display
        const resultsResponse = await chrome.runtime.sendMessage({ action: "getScrapingResults" });
        if (resultsResponse && resultsResponse.results) {
            updateResultsDisplay(resultsResponse.results.length);
        }

        // Handle auto-pause countdown
        if (statusResponse.isInAutoPause && statusResponse.autoPauseTimeRemaining > 0) {
            startAutoPauseCountdown(statusResponse.autoPauseTimeRemaining);
        } else {
            stopAutoPauseCountdown();
        }

        console.log(`Synced from background: ${currentScrapingState}`);
        return true;
    } catch (error) {
        console.error("Failed to sync state from background:", error);
        return false;
    }
}

// Message handler - only for UI updates, never modifies state
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    console.log("Received message:", message.action);

    try {
        switch (message.action) {
            case "autoPauseStarted":
                const restTimeSeconds = Math.floor(message.restTime / 1000);
                updateStatus(`Auto-paused after ${message.recordsProcessed} records. Resting for ${Math.floor(restTimeSeconds / 60)}m ${restTimeSeconds % 60}s...`);
                updateButtonStates("auto-paused");
                startAutoPauseCountdown(restTimeSeconds);
                break;

            case "autoPauseEnded":
                stopAutoPauseCountdown();
                updateStatus(message.naturalResume ?
                    `Auto-pause completed. Resuming at ${message.currentIndex}/${message.total}...` :
                    `Auto-pause cancelled. Resuming at ${message.currentIndex}/${message.total}...`);
                updateButtonStates("scraping");
                break;

            case "scrapingProgress":
                const recordsSinceLastPush = message.recordsSinceLastPush || 0;
                updateStatusWithAutoPush(`Processing ${message.currentIndex}/${message.total}`, recordsSinceLastPush);
                updateButtonStates("scraping");
                if (message.profile) {
                    updateResultsDisplay(message.validRecordsCount || 0);
                }
                break;

            case "scrapingCompleted":
                updateStatus(`Completed: ${message.total} profiles scraped`);
                updateButtonStates("completed");
                updateResultsDisplay(message.total || 0);
                break;

            case "scrapingStopped":
                updateStatusWithAutoPush(`Paused: ${message.completed}/${message.total} profiles`, message.recordsSinceLastPush || 0);
                updateButtonStates("paused");
                break;

            case "scrapingResumed":
                updateStatusWithAutoPush(`Resumed: ${message.currentIndex + 1}/${message.total} profiles`, message.recordsSinceLastPush || 0);
                updateButtonStates("scraping");
                break;

            case "autoPushStarted":
                updateStatus(`Auto-pushing ${message.recordCount} records to sheets...`);
                break;

            case "autoPushCompleted":
                updateStatus(`Processing ${message.currentIndex}/${message.total} (Auto-push completed)`);
                break;

            case "autoPushError":
                console.error("Auto-push error:", message.error);
                updateStatus(message.isFinalPush ?
                    `Final auto-push failed: ${message.error}` :
                    `Auto-push failed: ${message.error}`, true);
                break;

            case "pushCompleted":
                updateStatus("Data pushed to sheets successfully! ✅ Refresh your sheet to see updates.");
                updateButtonStates(message.preservedState || "completed");

                // Show helpful notification
                if (message.resultCount > 0) {
                    setTimeout(() => {
                        updateStatus(`${message.resultCount} profiles pushed. Open Google Sheets and press Ctrl+R (or Cmd+R) to refresh.`);
                    }, 2000);
                }
                break;

            case "dailyScrapeCountUpdated":
                currentDailyScrapeCount = message.count;
                updateScrapeLimitDisplay();
                break;

            case "dailyLimitReached":
                updateStatus("Daily scrape limit reached!", true);
                updateButtonStates("completed");
                alert(`Daily limit of ${maxScrapePerDay} profiles reached. Limit resets tomorrow.`);
                break;
        }

        sendResponse({ status: "received" });
    } catch (error) {
        console.error("Error processing message:", error);
        sendResponse({ status: "error", message: error.message });
    }

    return true;
});

async function refreshSheetData() {
    const sheetUrl = document.getElementById("sheetUrl").value.trim();
    if (!sheetUrl) {
        console.error("No sheet URL provided");
        return false;
    }

    const csvUrl = getCsvUrl(sheetUrl);
    if (!csvUrl) {
        console.error("Invalid CSV URL");
        return false;
    }

    try {
        const res = await fetch(csvUrl);
        if (!res.ok) throw new Error(`Failed to fetch. Status: ${res.status}`);

        const csvText = await res.text();
        currentSheetData = parseCsv(csvText);
        console.log(`Refreshed sheet data: ${currentSheetData.length} rows`);
        return true;
    } catch (err) {
        console.error("Error refreshing sheet data:", err);
        return false;
    }
}

function getCsvUrl(sheetUrl) {
    try {
        const match = sheetUrl.match(/\/d\/([a-zA-Z0-9-_]+)/);
        const gidMatch = sheetUrl.match(/gid=(\d+)/);

        if (!match) {
            console.error("Could not extract Sheet ID from URL");
            return null;
        }

        const sheetId = match[1];
        const gid = gidMatch ? gidMatch[1] : "0";
        return `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid}`;
    } catch (e) {
        console.error("Error parsing URL:", e);
        return null;
    }
}

function parseCsv(csvText) {
    const rows = [];
    const lines = csvText.split('\n');

    for (let line of lines) {
        if (!line.trim()) continue;

        const row = [];
        let current = '';
        let inQuotes = false;
        let i = 0;

        while (i < line.length) {
            const char = line[i];

            if (char === '"') {
                if (inQuotes && i + 1 < line.length && line[i + 1] === '"') {
                    current += '"';
                    i += 2;
                    continue;
                }
                inQuotes = !inQuotes;
            } else if (char === ',' && !inQuotes) {
                row.push(current.trim().replace(/^"|"$/g, ''));
                current = '';
            } else {
                current += char;
            }
            i++;
        }

        row.push(current.trim().replace(/^"|"$/g, ''));

        if (row.some(cell => cell && cell.trim())) {
            rows.push(row);
        }
    }

    return rows;
}

function populateDropdowns(headers) {
    const select = document.getElementById("personalColumn");
    if (!select) {
        console.error("Dropdown not found");
        return;
    }

    select.innerHTML = "";

    const defaultOpt = document.createElement("option");
    defaultOpt.value = "";
    defaultOpt.textContent = "Select Column";
    select.appendChild(defaultOpt);

    headers.forEach(header => {
        const option = document.createElement("option");
        option.value = header;
        option.textContent = header;
        select.appendChild(option);
    });

    // Restore saved selection (if not already done)
    chrome.storage.local.get(['selectedPersonalColumn']).then(result => {
        if (result.selectedPersonalColumn && select.value !== result.selectedPersonalColumn) {
            select.value = result.selectedPersonalColumn;
            console.log(`Restored column: ${result.selectedPersonalColumn}`);
        }
    });
}

function checkIfRowAlreadyScraped(row, headers) {
    if (!row || !headers || !Array.isArray(row) || !Array.isArray(headers)) {
        return false;
    }

    const indicatorColumns = [
        "Person - Designation",
        "Person - Current Position",
        "Person - Experience",
        "Person - Education",
        "Person - About"
    ];

    for (const columnName of indicatorColumns) {
        const columnIndex = headers.indexOf(columnName);
        if (columnIndex !== -1 && columnIndex < row.length) {
            const cellValue = row[columnIndex];
            if (cellValue &&
                typeof cellValue === 'string' &&
                cellValue.trim().length > 0 &&
                cellValue.trim() !== "N/A" &&
                cellValue.trim() !== "-" &&
                cellValue.trim() !== "NULL" &&
                !cellValue.trim().startsWith("ERROR:") &&
                !cellValue.trim().startsWith("Our services include") &&
                !cellValue.trim().startsWith("Specialities -")) {
                return true;
            }
        }
    }
    return false;
}

function extractLinkedInUrls() {
    if (!currentSheetData || currentSheetData.length < 2) {
        console.error("No sheet data available");
        return [];
    }

    const personalColumn = document.getElementById("personalColumn").value;
    if (!personalColumn) {
        console.error("No personal column selected");
        return [];
    }

    const headers = currentSheetData[0];
    const columnIndex = headers.indexOf(personalColumn);
    if (columnIndex === -1) {
        console.error("Column not found in headers");
        return [];
    }

    let linkedinUrls = [];
    let totalRows = 0, skippedRows = 0, invalidUrls = 0;

    for (let i = 1; i < currentSheetData.length; i++) {
        const row = currentSheetData[i];
        totalRows++;

        if (!row || row.length <= columnIndex) continue;

        const url = row[columnIndex];
        if (!url || !url.trim()) continue;

        const cleanUrl = url.trim();

        // Validate LinkedIn URL format
        if (!cleanUrl.toLowerCase().includes('linkedin.com/in/') ||
            cleanUrl.toLowerCase().endsWith('linkedin.com/in/') ||
            cleanUrl.toLowerCase().endsWith('linkedin.com/in') ||
            cleanUrl.length < 30) {
            invalidUrls++;
            continue;
        }

        // Check if already scraped
        if (checkIfRowAlreadyScraped(row, headers)) {
            skippedRows++;
            continue;
        }

        linkedinUrls.push(cleanUrl);
    }

    console.log(`Sheet analysis: ${totalRows} total, ${skippedRows} scraped, ${invalidUrls} invalid, ${linkedinUrls.length} to process`);
    return linkedinUrls;
}

function updateStatus(message, isError = false) {
    const status = document.querySelector(".status");
    if (status) {
        status.textContent = message;
        status.style.color = isError ? "#d93025" : "#888";
    }
}

function updateStatusWithAutoPush(message, recordsSinceLastPush = 0, interval = 10) {
    const pushInfo = recordsSinceLastPush > 0 ?
        ` (${recordsSinceLastPush}/${interval} until auto-push)` : "";
    updateStatus(message + pushInfo);
}

function updateButtonStates(state) {
    const enrichBtn = document.getElementById("enrichBtn");
    const pauseBtn = document.getElementById("pauseBtn");
    const pushBtn = document.getElementById("pushBtn");
    const resetBtn = document.getElementById("resetBtn");

    currentScrapingState = state;

    switch (state) {
        case "scraping":
            if (enrichBtn) {
                enrichBtn.disabled = true;
                enrichBtn.textContent = "Enriching...";
            }
            if (pauseBtn) {
                pauseBtn.disabled = false;
                pauseBtn.textContent = "Pause Scraping";
            }
            if (pushBtn) pushBtn.disabled = true;
            if (resetBtn) resetBtn.disabled = true;
            break;

        case "paused":
            if (enrichBtn) {
                enrichBtn.disabled = false;
                enrichBtn.textContent = "Resume Scraping";
            }
            if (pauseBtn) {
                pauseBtn.disabled = false;
                pauseBtn.textContent = "Resume Scraping";
            }
            if (pushBtn) pushBtn.disabled = false;
            if (resetBtn) resetBtn.disabled = false;
            break;

        case "auto-paused":
            if (enrichBtn) {
                enrichBtn.disabled = false;
                enrichBtn.textContent = "Resume Now";
            }
            if (pauseBtn) {
                pauseBtn.disabled = false;
                pauseBtn.textContent = "Cancel Auto-Pause";
            }
            if (pushBtn) pushBtn.disabled = false;
            if (resetBtn) resetBtn.disabled = false;
            break;

        case "completed":
            if (enrichBtn) {
                enrichBtn.disabled = false;
                enrichBtn.textContent = "Enrich Data";
            }
            if (pauseBtn) {
                pauseBtn.disabled = true;
                pauseBtn.textContent = "Pause Scraping";
            }
            if (pushBtn) pushBtn.disabled = false;
            if (resetBtn) resetBtn.disabled = false;
            break;

        case "idle":
        default:
            if (enrichBtn) {
                enrichBtn.disabled = false;
                enrichBtn.textContent = "Enrich Data";
            }
            if (pauseBtn) {
                pauseBtn.disabled = true;
                pauseBtn.textContent = "Pause Scraping";
            }
            if (pushBtn) pushBtn.disabled = true;
            if (resetBtn) resetBtn.disabled = false;
            break;
    }
}

function updateResultsDisplay(count) {
    const resultsSection = document.getElementById("resultsSection");
    const resultsCounter = document.getElementById("resultsCounter");

    if (count > 0) {
        if (resultsSection) resultsSection.classList.remove("hidden");
        if (resultsCounter) resultsCounter.textContent = `Results: ${count}`;
    } else {
        if (resultsSection) resultsSection.classList.add("hidden");
        if (resultsCounter) resultsCounter.textContent = "Results: 0";
    }
}

function startAutoPauseCountdown(seconds) {
    stopAutoPauseCountdown();

    let timeRemaining = seconds;
    autoPauseCountdown = setInterval(() => {
        timeRemaining--;
        const minutes = Math.floor(timeRemaining / 60);
        const secs = timeRemaining % 60;
        updateStatus(`Auto-paused. Resuming in ${minutes}m ${secs}s... (Click "Resume Now" or "Cancel Auto-Pause")`);

        if (timeRemaining <= 0) {
            stopAutoPauseCountdown();
        }
    }, 1000);
}

function stopAutoPauseCountdown() {
    if (autoPauseCountdown) {
        clearInterval(autoPauseCountdown);
        autoPauseCountdown = null;
    }
}

async function downloadResults() {
    try {
        const response = await chrome.runtime.sendMessage({ action: "getScrapingResults" });

        if (response && response.results && response.results.length > 0) {
            const jsonData = JSON.stringify(response.results, null, 2);
            const blob = new Blob([jsonData], { type: "application/json" });
            const url = URL.createObjectURL(blob);

            const a = document.createElement("a");
            a.href = url;
            a.download = `linkedin_profiles_${new Date().toISOString().split('T')[0]}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } else {
            alert("No results to download.");
        }
    } catch (error) {
        console.error("Error downloading results:", error);
        alert("Error downloading results.");
    }
}

async function clearResults() {
    try {
        await chrome.runtime.sendMessage({ action: "clearResults" });
        updateResultsDisplay(0);
        updateStatus("Results cleared");
    } catch (error) {
        console.error("Error clearing results:", error);
    }
}

// Sheet URL change handler
document.getElementById("sheetUrl")?.addEventListener("change", async (e) => {
    const url = e.target.value.trim();
    updateStatus("Loading...");

    const csvUrl = getCsvUrl(url);
    if (!csvUrl) {
        updateStatus("Invalid URL", true);
        return;
    }

    const match = url.match(/\/d\/([a-zA-Z0-9-_]+)/);
    const gidMatch = url.match(/gid=(\d+)/);
    const sheetId = match ? match[1] : "";
    const gid = gidMatch ? gidMatch[1] : "0";

    await chrome.storage.local.set({ sheetUrl: csvUrl, sheetId: sheetId, gid: gid });

    try {
        const res = await fetch(csvUrl);
        if (!res.ok) throw new Error(`Failed to fetch. Status: ${res.status}`);

        const csvText = await res.text();
        currentSheetData = parseCsv(csvText);

        if (currentSheetData.length > 0) {
            populateDropdowns(currentSheetData[0]);
            updateStatus("Loaded");
            fetchSheetMetadata(sheetId, gid);
        } else {
            updateStatus("No data found", true);
            updateSheetInfo(null, null);
        }
    } catch (err) {
        console.error("Fetch error:", err);
        updateStatus("Error loading", true);
        updateSheetInfo(null, null);
    }
});

// Column selection handler
document.getElementById("personalColumn")?.addEventListener("change", async (e) => {
    const selectedColumn = e.target.value;
    if (selectedColumn) {
        await chrome.storage.local.set({ selectedPersonalColumn: selectedColumn });
    }
});

function updateSheetInfo(sheetName, tabName) {
    const sheetNameEl = document.getElementById('sheetName');
    const tabNameEl = document.getElementById('tabName');
    if (sheetNameEl) sheetNameEl.textContent = sheetName || '-';
    if (tabNameEl) tabNameEl.textContent = tabName || '-';
}

async function fetchSheetMetadata(sheetId, gid) {
    try {
        const response = await chrome.runtime.sendMessage({ action: "getAccessToken" });
        if (!response || !response.token) {
            updateSheetInfo('Google Sheet', 'Tab ' + gid);
            return;
        }

        const metadataResponse = await fetch(
            `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}?fields=properties.title,sheets.properties`,
            {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${response.token}`,
                    "Content-Type": "application/json"
                }
            }
        );

        if (!metadataResponse.ok) throw new Error("Failed to fetch metadata");

        const data = await metadataResponse.json();
        const sheetTitle = data.properties.title;
        const targetSheet = data.sheets?.find(sheet =>
            sheet.properties.sheetId.toString() === gid.toString()
        );
        const tabTitle = targetSheet?.properties?.title || 'Sheet1';

        updateSheetInfo(sheetTitle, tabTitle);
    } catch (error) {
        console.warn("Could not fetch sheet metadata:", error);
        updateSheetInfo('Google Sheet', 'Tab ' + gid);
    }
}

async function handleEnrichButton() {
    const personalColumn = document.getElementById("personalColumn")?.value;
    if (!personalColumn) {
        updateStatus("Please select personal LinkedIn column", true);
        return;
    }

    if (currentDailyScrapeCount >= maxScrapePerDay) {
        updateStatus(`Daily limit of ${maxScrapePerDay} profiles reached`, true);
        alert(`Daily scraping limit reached. Resets tomorrow.`);
        return;
    }

    // Always check background state first
    const statusResponse = await chrome.runtime.sendMessage({ action: "getScrapeStatus" });

    if (!statusResponse) {
        updateStatus("Could not connect to background script", true);
        return;
    }

    // If background has active session (paused/auto-paused), attempt to resume
    if (statusResponse.status === "paused" || statusResponse.status === "auto-paused") {
        updateStatus("Resuming scraping...");

        try {
            let response;
            if (statusResponse.status === "auto-paused") {
                response = await chrome.runtime.sendMessage({ action: "cancelAutoPause" });
                stopAutoPauseCountdown();
            } else {
                response = await chrome.runtime.sendMessage({ action: "resumeScraping" });
            }

            if (response && (response.status === "resumed" || response.status === "cancelled")) {
                updateButtonStates("scraping");
            } else if (response && response.status === "session_invalid") {
                // Sheet changed during pause - notify user and start fresh
                updateStatus("Sheet changed since pause. Starting fresh scraping...", false);
                alert("The sheet URL was changed while scraping was paused. Starting a new scraping session with the current sheet.");

                // Force fresh start by continuing to the refresh logic below
                // (don't return here)
            } else {
                updateStatus("Error resuming scraping", true);
                return;
            }

            // If resumed successfully, exit
            if (response && (response.status === "resumed" || response.status === "cancelled")) {
                return;
            }
        } catch (error) {
            console.error("Error resuming:", error);
            updateStatus("Error resuming scraping", true);
            return;
        }
    }

    // Fresh start: always refresh sheet data to ensure we have latest
    updateStatus("Refreshing sheet data...");
    const refreshed = await refreshSheetData();
    if (!refreshed) {
        updateStatus("Failed to refresh sheet data", true);
        return;
    }

    const urls = extractLinkedInUrls();
    if (urls.length === 0) {
        updateStatus("No valid LinkedIn URLs found", true);
        return;
    }

    try {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tabs.length === 0) {
            updateStatus("No active tab found", true);
            return;
        }

        const currentTab = tabs[0];

        // Validate it's a valid tab for scraping
        if (!currentTab.url || currentTab.url.startsWith('chrome://') || currentTab.url.startsWith('edge://')) {
            updateStatus("Cannot use this tab. Please open any website first.", true);
            return;
        }

        updateStatus(`Starting scraping for ${urls.length} profiles...`);
        updateButtonStates("scraping");

        const response = await chrome.runtime.sendMessage({
            action: "startScraping",
            urls: urls,
            tabId: currentTab.id
        });

        if (response && response.status === "started") {
            updateStatus(`Scraping ${urls.length} profiles...`);
        } else if (response && response.status === "already_running") {
            updateStatus("Scraping already in progress", false);
        } else {
            updateStatus(`Error: ${response?.message || "Failed to start"}`, true);
            updateButtonStates("idle");
        }
    } catch (error) {
        console.error("Error starting scraping:", error);
        updateStatus("Error starting scraping", true);
        updateButtonStates("idle");
    }
}

async function handlePauseButton() {
    const pauseBtn = document.getElementById("pauseBtn");
    const currentText = pauseBtn?.textContent;

    try {
        if (currentText === "Pause Scraping") {
            updateStatus("Pausing scraping...");
            const response = await chrome.runtime.sendMessage({ action: "pauseScraping" });

            if (response && response.status === "paused") {
                updateStatus("Scraping paused");
                updateButtonStates("paused");
            } else {
                console.error("Pause response:", response);
                updateStatus("Error pausing", true);
            }
        }
        else if (currentText === "Resume Scraping") {
            updateStatus("Resuming scraping...");
            const response = await chrome.runtime.sendMessage({ action: "resumeScraping" });

            console.log("Resume response:", response);

            if (response && response.status === "resumed") {
                updateButtonStates("scraping");
                updateStatus("Scraping resumed");
            } else if (response && response.status === "session_invalid") {
                updateStatus("Session expired. Please start fresh.", true);
                alert(response.message || "Session expired. Please refresh the sheet and start a new scraping session.");
                updateButtonStates("idle");
            } else {
                console.error("Resume failed:", response);
                updateStatus(response?.message || "Error resuming", true);
            }
        }
        else if (currentText === "Cancel Auto-Pause") {
            const response = await chrome.runtime.sendMessage({ action: "cancelAutoPause" });

            if (response && response.status === "cancelled") {
                stopAutoPauseCountdown();
                updateStatus("Auto-pause cancelled, resuming...");
                updateButtonStates("scraping");
            } else {
                console.error("Cancel response:", response);
                updateStatus("Could not cancel auto-pause", true);
            }
        }
    } catch (error) {
        console.error("Error in pause button handler:", error);
        updateStatus("Error with pause/resume", true);
    }
}

async function handlePushButton() {
    const previousState = currentScrapingState;
    updateStatus("Pushing data to sheets...");

    try {
        const response = await chrome.runtime.sendMessage({ action: "pushToSheets" });

        if (response && response.success === true) {
            updateStatus("Data pushed successfully!");
            updateButtonStates(previousState === "paused" ? "paused" : "completed");
        } else {
            updateStatus(`Push failed: ${response?.error || "Unknown error"}`, true);
        }
    } catch (error) {
        console.error("Push failed:", error);
        updateStatus(`Error: ${error.message}`, true);
    }
}

function updateScrapeLimitDisplay() {
    const scrapeLimitEl = document.getElementById('scrapeLimit');
    if (scrapeLimitEl) {
        scrapeLimitEl.textContent = `${currentDailyScrapeCount}/${maxScrapePerDay}`;

        if (currentDailyScrapeCount >= maxScrapePerDay) {
            scrapeLimitEl.style.color = '#d93025';
        } else if (currentDailyScrapeCount >= maxScrapePerDay * 0.8) {
            scrapeLimitEl.style.color = '#f29900';
        } else {
            scrapeLimitEl.style.color = '#888';
        }
    }
}

async function handleResetButton() {
    // Get unpushed count
    const response = await chrome.runtime.sendMessage({ action: "getScrapingResults" });
    const unpushedCount = response.results ?
        response.results.length - (response.lastPushIndex || 0) : 0;

    // Show modal
    const modal = document.getElementById('resetModal');
    const unpushedWarning = document.getElementById('unpushedWarning');
    const unpushedCountEl = document.getElementById('unpushedCount');

    if (unpushedCount > 0) {
        unpushedWarning.classList.remove('hidden');
        unpushedCountEl.textContent = unpushedCount;
    } else {
        unpushedWarning.classList.add('hidden');
    }

    modal.classList.remove('hidden');
}

// Initialize on DOM load
document.addEventListener('DOMContentLoaded', async () => {
    console.log("Popup initializing...");

    // Sync state from background (single source of truth)
    const synced = await syncStateFromBackground();
    if (!synced) {
        updateStatus("Could not connect to background script", true);
    }

    // Start periodic state sync (every 5 seconds when visible)
    syncInterval = setInterval(async () => {
        if (document.visibilityState === 'visible') {
            await syncStateFromBackground();
        }
    }, 5000);

    // Restore sheet URL and data
    const stored = await chrome.storage.local.get(['sheetUrl', 'sheetId', 'gid', 'selectedPersonalColumn']);
    if (stored.sheetUrl && stored.sheetId && stored.gid) {
        const sheetUrlInput = document.getElementById("sheetUrl");
        if (sheetUrlInput) {
            const originalUrl = `https://docs.google.com/spreadsheets/d/${stored.sheetId}/edit#gid=${stored.gid}`;
            sheetUrlInput.value = originalUrl;

            // Fetch sheet metadata for display
            fetchSheetMetadata(stored.sheetId, stored.gid);

            // Load sheet data to populate dropdown
            try {
                const csvUrl = `https://docs.google.com/spreadsheets/d/${stored.sheetId}/export?format=csv&gid=${stored.gid}`;
                const res = await fetch(csvUrl);
                if (res.ok) {
                    const csvText = await res.text();
                    currentSheetData = parseCsv(csvText);

                    if (currentSheetData.length > 0) {
                        populateDropdowns(currentSheetData[0]);

                        // Restore column selection after dropdown is populated
                        if (stored.selectedPersonalColumn) {
                            const select = document.getElementById("personalColumn");
                            if (select) {
                                select.value = stored.selectedPersonalColumn;
                                console.log(`Restored column selection: ${stored.selectedPersonalColumn}`);
                            }
                        }
                    }
                }
            } catch (error) {
                console.warn("Could not load sheet data on startup:", error);
            }
        }
    }

    // Initialize daily limits
    chrome.storage.local.get(['dailyScrapeCount', 'lastScrapeDate', 'maxScrapePerDay'], (result) => {
        const today = new Date().toDateString();

        if (result.lastScrapeDate === today) {
            currentDailyScrapeCount = result.dailyScrapeCount || 0;
        } else {
            currentDailyScrapeCount = 0;
            chrome.storage.local.set({ dailyScrapeCount: 0, lastScrapeDate: today });
        }

        maxScrapePerDay = result.maxScrapePerDay || 100;
        const input = document.getElementById('maxScrapePerDay');
        if (input) input.value = maxScrapePerDay;
        updateScrapeLimitDisplay();
    });

    // Max scrape limit input handler
    const maxScrapeInput = document.getElementById('maxScrapePerDay');
    if (maxScrapeInput) {
        maxScrapeInput.addEventListener('change', async (e) => {
            let value = Math.min(100, Math.max(1, parseInt(e.target.value) || 100));
            maxScrapePerDay = value;
            e.target.value = value;
            await chrome.storage.local.set({ maxScrapePerDay: value });
            await chrome.runtime.sendMessage({ action: "setMaxScrapePerDay", maxLimit: value });
        });
    }

    // Button event listeners
    document.getElementById("enrichBtn")?.addEventListener("click", handleEnrichButton);
    document.getElementById("pauseBtn")?.addEventListener("click", handlePauseButton);
    document.getElementById("pushBtn")?.addEventListener("click", handlePushButton);
    document.getElementById("downloadBtn")?.addEventListener("click", downloadResults);
    document.getElementById("clearBtn")?.addEventListener("click", clearResults);
    document.getElementById("resetBtn")?.addEventListener("click", handleResetButton);

    // Modal confirm button
    document.getElementById('confirmReset')?.addEventListener('click', async () => {
        const modal = document.getElementById('resetModal');
        modal.classList.add('hidden');

        // Actual reset logic
        await chrome.runtime.sendMessage({ action: "resetSession" });
        await chrome.storage.local.remove([
            'scrapedResults',
            'lastPushIndex',
            'resultsTimestamp',
            'backgroundState',
            'autoPauseState'
        ]);

        updateStatus("Session reset. Ready to start fresh.");
        updateButtonStates("idle");
        updateResultsDisplay(0);
    });

    // Modal cancel button
    document.getElementById('cancelReset')?.addEventListener('click', () => {
        document.getElementById('resetModal').classList.add('hidden');
    });

    // Close modal on overlay click
    document.querySelector('.modal-overlay')?.addEventListener('click', () => {
        document.getElementById('resetModal').classList.add('hidden');
    });
    // Auto-push interval selector
    const autoPushSelect = document.getElementById("autoPushInterval");
    if (autoPushSelect) {
        autoPushSelect.addEventListener("change", async (e) => {
            const interval = parseInt(e.target.value);
            await chrome.runtime.sendMessage({ action: "setAutoPushInterval", interval: interval });
            updateStatus(`Auto-push set to every ${interval} records`);
        });
    }
});

// Cleanup on unload
window.addEventListener('unload', () => {
    if (syncInterval) {
        clearInterval(syncInterval);
    }
    stopAutoPauseCountdown();
});