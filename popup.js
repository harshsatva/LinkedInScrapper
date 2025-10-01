let currentSheetData = null;
let scrapedResults = [];
let currentScrapingState = "idle";
let autoPauseCountdown = null;
let autoPauseTimeRemaining = 0;
let maxScrapePerDay;
let currentDailyScrapeCount;

// FIXED: Add state synchronization variables
let lastKnownState = null;
let stateVerificationTimeout = null;
let isUpdatingState = false;

// NEW: Debounced state persistence
let statePersistTimeout = null;

// NEW: Persist popup state to storage
async function persistPopupState() {
    if (statePersistTimeout) {
        clearTimeout(statePersistTimeout);
    }
    
    statePersistTimeout = setTimeout(async () => {
        try {
            const stateToSave = {
                currentSheetData: currentSheetData,
                scrapedResults: scrapedResults,
                currentScrapingState: currentScrapingState,
                lastPersistTime: Date.now()
            };
            
            await chrome.storage.local.set({ popupState: stateToSave });
            console.log("✅ Popup state persisted");
        } catch (error) {
            console.warn("⚠️ Could not persist popup state:", error);
        }
    }, 500); // Debounce by 500ms
}

// NEW: Restore popup state from storage
async function restorePopupState() {
    try {
        const stored = await chrome.storage.local.get(['popupState', 'sheetUrl']);
        
        if (stored.popupState) {
            const state = stored.popupState;
            
            // Restore sheet data
            if (state.currentSheetData && Array.isArray(state.currentSheetData)) {
                currentSheetData = state.currentSheetData;
                console.log(`✅ Restored ${currentSheetData.length} rows of sheet data`);
                
                // Populate dropdowns with restored headers
                if (currentSheetData.length > 0) {
                    populateDropdowns(currentSheetData[0]);
                }
            }
            
            // Restore scraped results
            if (state.scrapedResults && Array.isArray(state.scrapedResults)) {
                scrapedResults = state.scrapedResults;
                console.log(`✅ Restored ${scrapedResults.length} scraped results`);
                
                // Update UI to show results
                if (scrapedResults.length > 0) {
                    const resultsSection = document.getElementById("resultsSection");
                    const resultsCounter = document.getElementById("resultsCounter");
                    if (resultsSection) resultsSection.classList.remove("hidden");
                    if (resultsCounter) resultsCounter.textContent = `Results: ${scrapedResults.length}`;
                }
            }
            
            // Restore scraping state
            if (state.currentScrapingState) {
                currentScrapingState = state.currentScrapingState;
                console.log(`✅ Restored scraping state: ${currentScrapingState}`);
            }
            
            console.log("✅ Popup state fully restored");
        }
        
        // Restore sheet URL in input field
        if (stored.sheetUrl) {
            const sheetUrlInput = document.getElementById("sheetUrl");
            if (sheetUrlInput) {
                // Extract the original sheet URL format from CSV URL
                const match = stored.sheetUrl.match(/\/d\/([a-zA-Z0-9-_]+)/);
                const gidMatch = stored.sheetUrl.match(/gid=(\d+)/);
                if (match) {
                    const sheetId = match[1];
                    const gid = gidMatch ? gidMatch[1] : "0";
                    const originalUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/edit#gid=${gid}`;
                    sheetUrlInput.value = originalUrl;
                    
                    // Fetch and display sheet metadata
                    fetchSheetMetadata(sheetId, gid);
                }
            }
        }
        
    } catch (error) {
        console.error("❌ Error restoring popup state:", error);
    }
}

async function verifyScrapeState() {
    if (isUpdatingState) {
        console.log("🔄 State update in progress, skipping verification");
        return;
    }

    try {
        const response = await chrome.runtime.sendMessage({ action: "getScrapeStatus" });
        if (response && response.status) {
            if (response.status !== currentScrapingState) {
                console.log(`🔄 State mismatch detected: popup=${currentScrapingState}, background=${response.status}`);

                // FIXED: Prevent infinite loops by checking if state actually changed
                if (!lastKnownState || lastKnownState !== response.status) {
                    lastKnownState = response.status;

                    if (response.isInAutoPause && currentScrapingState !== "auto-paused") {
                        console.log("🔄 Background is in auto-pause, updating popup state");
                        updateButtonStates("auto-paused");

                        if (response.autoPauseTimeRemaining > 0) {
                            startAutoPauseCountdown(response.autoPauseTimeRemaining);
                        }
                    } else {
                        updateButtonStates(response.status);
                    }
                }
            }
            
            // Sync results count from background
            if (response.resultsCount !== undefined && response.resultsCount !== scrapedResults.length) {
                console.log(`🔄 Syncing results count: ${scrapedResults.length} -> ${response.resultsCount}`);
                // Request full results from background to sync
                const resultsResponse = await chrome.runtime.sendMessage({ action: "getScrapingResults" });
                if (resultsResponse && resultsResponse.results) {
                    scrapedResults = resultsResponse.results;
                    updateResultsDisplay();
                    await persistPopupState();
                }
            }
        }
    } catch (error) {
        console.error("❌ Error verifying scrape state:", error);
    }
}

// NEW: Helper function to update results display
function updateResultsDisplay() {
    const resultsSection = document.getElementById("resultsSection");
    const resultsCounter = document.getElementById("resultsCounter");
    
    if (scrapedResults.length > 0) {
        if (resultsSection) resultsSection.classList.remove("hidden");
        if (resultsCounter) resultsCounter.textContent = `Results: ${scrapedResults.length}`;
    } else {
        if (resultsSection) resultsSection.classList.add("hidden");
        if (resultsCounter) resultsCounter.textContent = "Results: 0";
    }
}

// FIXED: Debounced state verification
function scheduleStateVerification(delay = 1000) {
    if (stateVerificationTimeout) {
        clearTimeout(stateVerificationTimeout);
    }
    stateVerificationTimeout = setTimeout(verifyScrapeState, delay);
}

// FIXED: Improved message listener with better error handling
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    console.log("📨 Received message:", message.action);

    try {
        if (message.action === "autoPauseStarted") {
            const restTimeSeconds = Math.floor(message.restTime / 1000);
            updateStatus(`Auto-paused after ${message.recordsProcessed} records. Resting for ${Math.floor(restTimeSeconds / 60)}m ${restTimeSeconds % 60}s...`);
            updateButtonStates("auto-paused");
            startAutoPauseCountdown(restTimeSeconds);
            persistPopupState(); // NEW: Persist state
        }
        else if (message.action === "autoPauseEnded") {
            console.log("🔄 Auto-pause ended, cleaning up and resuming...");
            stopAutoPauseCountdown();

            if (message.naturalResume) {
                updateStatus(`Auto-pause completed naturally. Resuming at ${message.currentIndex}/${message.total}...`);
            } else {
                updateStatus(`Auto-pause cancelled. Resuming at ${message.currentIndex}/${message.total}...`);
            }

            updateButtonStates("scraping");
            scheduleStateVerification(1000);
            persistPopupState(); // NEW: Persist state
        }
        else if (message.action === "scrapingProgress") {
            const recordsSinceLastPush = message.recordsSinceLastPush || 0;
            const messageText = `Processing ${message.currentIndex}/${message.total}`;

            updateStatusWithAutoPush(messageText, recordsSinceLastPush);
            currentScrapingState = "scraping";
            updateButtonStates("scraping", true);

            if (message.profile) {
                addResult(message.profile);
                persistPopupState(); // NEW: Persist after adding result
            }
        }
        else if (message.action === "scrapingCompleted") {
            const messageText = `Completed: ${message.total} profiles scraped`;
            updateStatus(messageText);
            updateButtonStates("completed");

            if (message.results && message.results.length > 0) {
                scrapedResults = message.results;
                updateResultsDisplay();
                persistPopupState(); // NEW: Persist final results
            }
        }
        else if (message.action === "scrapingStopped") {
            const recordsSinceLastPush = message.recordsSinceLastPush || 0;
            const messageText = `Paused: ${message.completed}/${message.total} profiles`;

            updateStatusWithAutoPush(messageText, recordsSinceLastPush);
            updateButtonStates("paused");
            persistPopupState(); // NEW: Persist state
        }
        else if (message.action === "scrapingResumed") {
            const recordsSinceLastPush = message.recordsSinceLastPush || 0;
            const messageText = `Resumed: ${message.currentIndex + 1}/${message.total} profiles`;

            updateStatusWithAutoPush(messageText, recordsSinceLastPush);
            updateButtonStates("scraping");
            persistPopupState(); // NEW: Persist state
        }
        else if (message.action === "autoPushStarted") {
            const messageText = `Auto-pushing ${message.recordCount} records to sheets...`;
            updateStatus(messageText);
        }
        else if (message.action === "autoPushCompleted") {
            const messageText = `Processing ${message.currentIndex}/${message.total} (Auto-push completed ✅)`;
            updateStatus(messageText);
        }
        else if (message.action === "autoPushError") {
            const errorMsg = message.isFinalPush ?
                `Final auto-push failed: ${message.error}` :
                `Auto-push failed: ${message.error}`;
            console.error("❌ Auto-push error:", errorMsg);
            updateStatus(errorMsg, true);
        }
        else if (message.action === "pushCompleted") {
            const pushMsg = "Data pushed to sheets successfully! ✅";
            updateStatus(pushMsg);
            updateButtonStates(message.preservedState || "completed");
        }
        else if (message.action === "dailyScrapeCountUpdated") {
            currentDailyScrapeCount = message.count;
            updateScrapeLimitDisplay();
        }
        else if (message.action === "dailyLimitReached") {
            updateStatus("Daily scrape limit reached!", true);
            updateButtonStates("completed");
            alert(`Daily limit of ${maxScrapePerDay} profiles reached. Limit resets tomorrow.`);
        }

        sendResponse({ status: "received" });
    } catch (error) {
        console.error("❌ Error processing message:", error);
        sendResponse({ status: "error", message: error.message });
    }

    return true; // Keep message channel open
});

async function refreshSheetData() {
    const sheetUrl = document.getElementById("sheetUrl").value.trim();
    if (!sheetUrl) return false;

    const csvUrl = getCsvUrl(sheetUrl);
    if (!csvUrl) return false;

    try {
        const res = await fetch(csvUrl);
        if (!res.ok) throw new Error(`Failed to fetch. Status: ${res.status}`);

        const csvText = await res.text();
        const rows = parseCsv(csvText);
        currentSheetData = rows;
        await persistPopupState(); // NEW: Persist after refresh
        return true;
    } catch (err) {
        console.error("❌ Error refreshing sheet data:", err);
        return false;
    }
}

function getCsvUrl(sheetUrl) {
    try {
        const match = sheetUrl.match(/\/d\/([a-zA-Z0-9-_]+)/);
        const gidMatch = sheetUrl.match(/gid=(\d+)/);
        if (!match) {
            console.error("❌ Could not extract Sheet ID from URL:", sheetUrl);
            return null;
        }

        const sheetId = match[1];
        const gid = gidMatch ? gidMatch[1] : "0";
        return `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid}`;
    } catch (e) {
        console.error("❌ Error parsing URL:", e);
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
                } else {
                    inQuotes = !inQuotes;
                }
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

    console.log(`📊 Parsed ${rows.length} rows from CSV`);
    return rows;
}

function populateDropdowns(headers) {
    const dropdownIds = ["personalColumn"];

    dropdownIds.forEach(id => {
        const select = document.getElementById(id);
        if (!select) {
            console.error(`❌ Dropdown with ID '${id}' not found in DOM`);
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
    });
    
    // NEW: Restore previously selected column
    chrome.storage.local.get(['selectedPersonalColumn']).then(result => {
        if (result.selectedPersonalColumn) {
            const select = document.getElementById("personalColumn");
            if (select) {
                select.value = result.selectedPersonalColumn;
                console.log(`✅ Restored column selection: ${result.selectedPersonalColumn}`);
            }
        }
    });
}

function checkIfRowAlreadyScraped(row, headers) {
    if (!row || !headers || !Array.isArray(row) || !Array.isArray(headers)) {
        console.warn("⚠️ Invalid row or headers for scrape check:", { row: row?.length, headers: headers?.length });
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
                cellValue.trim() !== "" &&
                !cellValue.trim().startsWith("ERROR:") &&
                !cellValue.trim().startsWith("Our services include") &&
                !cellValue.trim().startsWith("Specialities -") &&
                !cellValue.trim().startsWith("We use software") &&
                !cellValue.trim().startsWith("Operating throughout")) {

                console.log(`✅ Row already scraped - found data in ${columnName}: "${cellValue.substring(0, 50)}..."`);
                return true;
            }
        }
    }

    return false;
}

function extractLinkedInUrls() {
    if (!currentSheetData || currentSheetData.length < 2) {
        console.error("❌ No sheet data available or insufficient rows");
        return [];
    }

    const personalColumn = document.getElementById("personalColumn").value;
    if (!personalColumn) {
        console.error("❌ No personal column selected");
        return [];
    }

    const headers = currentSheetData[0];
    const columnIndex = headers.indexOf(personalColumn);
    if (columnIndex === -1) {
        console.error("❌ Column not found in headers:", personalColumn);
        console.log("Available headers:", headers);
        return [];
    }

    let linkedinUrls = [];
    let totalRows = 0;
    let skippedRows = 0;
    let invalidUrls = 0;

    for (let i = 1; i < currentSheetData.length; i++) {
        const row = currentSheetData[i];
        totalRows++;

        if (!row || row.length <= columnIndex) {
            continue;
        }

        const url = row[columnIndex];
        if (!url || !url.trim()) {
            continue;
        }

        const cleanUrl = url.trim();

        if (!cleanUrl.toLowerCase().includes('linkedin.com/in/')) {
            invalidUrls++;
            continue;
        }

        if (cleanUrl.toLowerCase().endsWith('linkedin.com/in/') ||
            cleanUrl.toLowerCase().endsWith('linkedin.com/in') ||
            cleanUrl.length < 30 ||
            cleanUrl.includes('Our services include') ||
            cleanUrl.includes('Specialities -') ||
            cleanUrl.includes('We use software') ||
            cleanUrl.includes('Operating throughout')) {
            invalidUrls++;
            console.log(`⚠️ Invalid LinkedIn URL at row ${i}: "${cleanUrl.substring(0, 50)}..."`);
            continue;
        }

        const hasExistingData = checkIfRowAlreadyScraped(row, headers);
        if (hasExistingData) {
            skippedRows++;
            console.log(`⏭️ Skipping row ${i} (${cleanUrl.substring(0, 50)}...) - already has data`);
            continue;
        }

        linkedinUrls.push(cleanUrl);
    }

    console.log(`📊 Sheet analysis: ${totalRows} total, ${skippedRows} already scraped, ${invalidUrls} invalid URLs, ${linkedinUrls.length} to process`);

    if (linkedinUrls.length === 0) {
        console.warn("⚠️ No valid LinkedIn URLs found for processing");
        if (invalidUrls > 0) {
            console.log(`Found ${invalidUrls} invalid URLs - check if the correct column is selected`);
        }
    }
    return linkedinUrls;
}

function updateStatus(message, isError = false) {
    const status = document.querySelector(".status");
    status.textContent = message;
    status.style.color = isError ? "#d93025" : "#888";
    console.log(`📊 Status: ${message}`);
}

function updateStatusWithAutoPush(message, recordsSinceLastPush = 0, autoPushInterval = 10) {
    const pushInfo = recordsSinceLastPush > 0 ?
        ` (${recordsSinceLastPush}/${autoPushInterval} until auto-push)` : "";
    updateStatus(message + pushInfo);
}

// FIXED: Improved button state management with race condition prevention
function updateButtonStates(state, preserveState = false) {
    if (isUpdatingState) {
        console.log("🔄 State update in progress, queuing button update");
        setTimeout(() => updateButtonStates(state, preserveState), 100);
        return;
    }

    isUpdatingState = true;

    const enrichBtn = document.getElementById("enrichBtn");
    const pauseBtn = document.getElementById("pauseBtn");
    const pushBtn = document.getElementById("pushBtn");

    if (!preserveState) {
        console.log(`🔄 State transition: ${currentScrapingState} → ${state}`);
        currentScrapingState = state;
    }

    try {
        switch (currentScrapingState) {
            case "scraping":
                if (enrichBtn) {
                    enrichBtn.disabled = true;
                    enrichBtn.textContent = "Enriching...";
                }
                if (pauseBtn) {
                    pauseBtn.disabled = false;
                    pauseBtn.textContent = "Pause Scraping";
                }
                if (pushBtn) {
                    pushBtn.disabled = true;
                }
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
                if (pushBtn) {
                    pushBtn.disabled = false;
                }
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
                if (pushBtn) {
                    pushBtn.disabled = false;
                }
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
                if (pushBtn) {
                    pushBtn.disabled = false;
                }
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
                if (pushBtn) {
                    pushBtn.disabled = true;
                }
                break;
        }
        
        persistPopupState(); // NEW: Persist state after button update
    } catch (error) {
        console.error("❌ Error updating button states:", error);
    } finally {
        isUpdatingState = false;
    }
}

function addResult(profile) {
    scrapedResults.push(profile);
    updateResultsDisplay();
    persistPopupState(); // NEW: Persist after adding result
}

function clearResults() {
    scrapedResults = [];
    updateResultsDisplay();
    persistPopupState(); // NEW: Persist after clearing
}

function startAutoPauseCountdown(seconds) {
    console.log(`⏱️ Starting auto-pause countdown: ${seconds} seconds`);
    stopAutoPauseCountdown();

    autoPauseTimeRemaining = seconds;

    autoPauseCountdown = setInterval(() => {
        autoPauseTimeRemaining--;

        const minutes = Math.floor(autoPauseTimeRemaining / 60);
        const secs = autoPauseTimeRemaining % 60;

        updateStatus(`Auto-paused. Resuming in ${minutes}m ${secs}s... (Click "Resume Now" or "Cancel Auto-Pause")`);

        if (autoPauseTimeRemaining <= 0) {
            console.log("⏱️ Auto-pause countdown completed");
            stopAutoPauseCountdown();
        }
    }, 1000);
}

function stopAutoPauseCountdown() {
    if (autoPauseCountdown) {
        console.log("⏹️ Stopping auto-pause countdown");
        clearInterval(autoPauseCountdown);
        autoPauseCountdown = null;
        autoPauseTimeRemaining = 0;
    }
}

async function downloadResults() {
    try {
        const response = await chrome.runtime.sendMessage({
            action: "getScrapingResults"
        });

        if (response.results && response.results.length > 0) {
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
            console.warn("⚠️ No results available for download");
            alert("No results to download. Please scrape some profiles first.");
        }
    } catch (error) {
        console.error("❌ Error downloading results:", error);
        alert("Error downloading results. Please try again.");
    }
}

// FIXED: Sheet URL change handler with better error handling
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

    await chrome.storage.local.set({
        sheetUrl: csvUrl,
        sheetId: sheetId,
        gid: gid
    });

    try {
        const res = await fetch(csvUrl);
        if (!res.ok) throw new Error(`Failed to fetch. Status: ${res.status}`);

        const csvText = await res.text();
        const rows = parseCsv(csvText);
        currentSheetData = rows;

        if (rows.length > 0) {
            const headers = rows[0];
            populateDropdowns(headers);
            updateStatus("Loaded ✅");
            fetchSheetMetadata(sheetId, gid);
            await persistPopupState(); // NEW: Persist after loading sheet
        } else {
            updateStatus("No data found", true);
            console.warn("⚠️ CSV contained no rows");
            updateSheetInfo(null, null);
        }
    } catch (err) {
        console.error("❌ Fetch/Parsing error:", err);
        updateStatus("Error loading", true);
        updateSheetInfo(null, null);
    }
});

// NEW: Save column selection
document.getElementById("personalColumn")?.addEventListener("change", async (e) => {
    const selectedColumn = e.target.value;
    if (selectedColumn) {
        await chrome.storage.local.set({ selectedPersonalColumn: selectedColumn });
        console.log(`✅ Saved column selection: ${selectedColumn}`);
    }
});

function updateSheetInfo(sheetName, tabName) {
    const sheetNameEl = document.getElementById('sheetName');
    const tabNameEl = document.getElementById('tabName');

    if (sheetNameEl) {
        sheetNameEl.textContent = sheetName || '-';
    }
    if (tabNameEl) {
        tabNameEl.textContent = tabName || '-';
    }
}

async function fetchSheetMetadata(sheetId, gid) {
    try {
        const response = await chrome.runtime.sendMessage({
            action: "getAccessToken"
        });

        if (!response || !response.token) {
            console.warn("No access token available");
            updateSheetInfo('Google Sheet', 'Tab ' + gid);
            return;
        }

        const token = response.token;

        const metadataResponse = await fetch(
            `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}?fields=properties.title,sheets.properties`,
            {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json"
                }
            }
        );

        if (!metadataResponse.ok) {
            throw new Error(`Failed to fetch metadata: ${metadataResponse.status}`);
        }

        const data = await metadataResponse.json();
        const sheetTitle = data.properties.title;
        const targetSheet = data.sheets?.find(
            sheet => sheet.properties.sheetId.toString() === gid.toString()
        );
        const tabTitle = targetSheet?.properties?.title || 'Sheet1';

        updateSheetInfo(sheetTitle, tabTitle);

    } catch (error) {
        console.warn("Could not fetch sheet metadata:", error);
        updateSheetInfo('Google Sheet', 'Tab ' + gid);
    }
}

// FIXED: Enhanced enrich button handler with better state management
async function handleEnrichButton() {
    const personalColumn = document.getElementById("personalColumn")?.value;
    if (!personalColumn) {
        updateStatus("Please select personal LinkedIn column", true);
        return;
    }

    if (currentDailyScrapeCount >= maxScrapePerDay) {
        updateStatus(`Daily limit of ${maxScrapePerDay} profiles reached`, true);
        alert(`You've reached your daily scraping limit of ${maxScrapePerDay} profiles. The limit will reset tomorrow.`);
        return;
    }

    if (isUpdatingState) {
        console.log("🔄 State update in progress, ignoring enrich button click");
        return;
    }

    if (currentScrapingState === "paused" || currentScrapingState === "auto-paused") {
        updateStatus("Resuming scraping...");

        try {
            let response;

            if (currentScrapingState === "auto-paused") {
                console.log("🔄 Cancelling auto-pause and resuming...");
                response = await chrome.runtime.sendMessage({ action: "cancelAutoPause" });
                stopAutoPauseCountdown();
            } else {
                response = await chrome.runtime.sendMessage({ action: "resumeScraping" });
            }

            if (response && (response.status === "resumed" || response.status === "cancelled")) {
                updateButtonStates("scraping");
                scheduleStateVerification(1000);
            } else {
                updateStatus("Error resuming scraping", true);
                console.error("❌ Resume response:", response);
            }
        } catch (error) {
            console.error("❌ Error resuming scraping:", error);
            updateStatus("Error resuming scraping", true);
        }
        return;
    }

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
        updateStatus(`Starting scraping for ${urls.length} profiles...`);

        updateButtonStates("scraping");

        const messagePromise = chrome.runtime.sendMessage({
            action: "startScraping",
            urls: urls,
            tabId: currentTab.id
        });

        const timeoutPromise = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Message timeout')), 30000)
        );

        let response;
        try {
            response = await Promise.race([messagePromise, timeoutPromise]);
        } catch (timeoutError) {
            console.warn("⚠️ Message timeout, verifying actual state...");

            await new Promise(resolve => setTimeout(resolve, 2000));

            try {
                const statusResponse = await chrome.runtime.sendMessage({ action: "getScrapeStatus" });
                if (statusResponse && statusResponse.status === "scraping") {
                    console.log("✅ Scraping actually started despite timeout");
                    updateStatus(`Scraping ${urls.length} profiles... (Started successfully)`);
                    return;
                }
            } catch (statusError) {
                console.error("❌ Could not verify status after timeout:", statusError);
            }

            updateButtonStates("idle");
            throw timeoutError;
        }

        if (response && response.status === "started") {
            updateStatus(`Scraping ${urls.length} profiles...`);
            updateButtonStates("scraping");
        } else if (response && response.status === "already_running") {
            updateStatus("Scraping already in progress", false);
        } else if (response && response.status === "processing") {
            updateStatus("Processing previous request, please wait...", false);
        } else {
            console.error("❌ Unexpected response:", response);
            updateStatus(`Error: ${response?.message || "Failed to start scraping"}`, true);
        }
    } catch (error) {
        console.error("❌ Error in enrich button handler:", error);
        if (error.message === 'Message timeout') {
            updateStatus("Request timed out - background script may be busy", true);
            scheduleStateVerification(2000);
        } else if (error.message.includes('message port closed')) {
            updateStatus("Connection lost - please try again", true);
        } else {
            updateStatus("Error starting scraping", true);
        }
    }
}

async function handlePauseButton() {
    const pauseBtn = document.getElementById("pauseBtn");
    const currentText = pauseBtn?.textContent;
    console.log(`🔘 Pause button clicked: ${currentText}`);

    if (isUpdatingState) {
        console.log("🔄 State update in progress, ignoring pause button click");
        return;
    }

    try {
        if (currentText === "Pause Scraping") {
            updateStatus("Pausing scraping...");
            const response = await chrome.runtime.sendMessage({ action: "pauseScraping" });

            if (response && response.status === "paused") {
                updateStatus("Scraping paused");
                updateButtonStates("paused");
            } else {
                updateStatus("Error pausing scraping", true);
            }
        }
        else if (currentText === "Resume Scraping") {
            updateStatus("Resuming scraping...");

            const response = await chrome.runtime.sendMessage({ action: "resumeScraping" });

            if (response && response.status === "resumed") {
                updateButtonStates("scraping");
                scheduleStateVerification(1000);
            } else {
                updateStatus("Error resuming scraping", true);
            }
        }
        else if (currentText === "Cancel Auto-Pause") {
            console.log("🚫 Cancelling auto-pause...");

            const response = await chrome.runtime.sendMessage({ action: "cancelAutoPause" });

            if (response && response.status === "cancelled") {
                stopAutoPauseCountdown();
                updateStatus("Auto-pause cancelled, resuming...");
                updateButtonStates("scraping");
                scheduleStateVerification(1000);
            } else {
                updateStatus("Could not cancel auto-pause", true);
            }
        }
    } catch (error) {
        console.error("❌ Error in pause button handler:", error);
        updateStatus("Error with pause/resume operation", true);
    }
}

async function handlePushButton() {
    const previousState = currentScrapingState;
    updateStatus("Pushing data to sheets...");

    try {
        const response = await chrome.runtime.sendMessage({ action: "pushToSheets" });

        if (response && response.success === true) {
            updateStatus("Data pushed successfully!");
            if (previousState === "paused") {
                updateButtonStates("paused");
            } else if (previousState === "completed") {
                updateButtonStates("completed");
            }
        } else {
            updateStatus(`Push failed: ${response?.error || "Unknown error"}`, true);
        }
    } catch (error) {
        console.error("❌ Push request failed:", error);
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

document.addEventListener('DOMContentLoaded', async () => {
    console.log("🚀 Popup DOM loaded, initializing...");

    // NEW: Restore popup state first
    await restorePopupState();

    chrome.storage.local.get(['dailyScrapeCount', 'lastScrapeDate', 'maxScrapePerDay'], (result) => {
        const today = new Date().toDateString();

        if (result.lastScrapeDate === today) {
            currentDailyScrapeCount = result.dailyScrapeCount || 0;
        } else {
            currentDailyScrapeCount = 0;
            chrome.storage.local.set({
                dailyScrapeCount: 0,
                lastScrapeDate: today
            });
        }

        maxScrapePerDay = result.maxScrapePerDay || 100;
        document.getElementById('maxScrapePerDay').value = maxScrapePerDay;
        updateScrapeLimitDisplay();
    });

    const maxScrapeInput = document.getElementById('maxScrapePerDay');
    if (maxScrapeInput) {
        maxScrapeInput.addEventListener('change', async (e) => {
            let value = parseInt(e.target.value) || 100;
            if (value > 100) value = 100;
            if (value < 1) value = 1;

            maxScrapePerDay = value;
            e.target.value = value;

            await chrome.storage.local.set({ maxScrapePerDay: value });
            await chrome.runtime.sendMessage({
                action: "setMaxScrapePerDay",
                maxLimit: value
            });
        });
    }

    setTimeout(() => verifyScrapeState(), 1000);

    const enrichBtn = document.getElementById("enrichBtn");
    if (enrichBtn) {
        enrichBtn.addEventListener("click", handleEnrichButton);
    }

    const pauseBtn = document.getElementById("pauseBtn");
    if (pauseBtn) {
        pauseBtn.addEventListener("click", handlePauseButton);
    }

    const pushBtn = document.getElementById("pushBtn");
    if (pushBtn) {
        pushBtn.addEventListener("click", handlePushButton);
    }

    const downloadBtn = document.getElementById("downloadBtn");
    if (downloadBtn) {
        downloadBtn.addEventListener("click", downloadResults);
    }

    const clearBtn = document.getElementById("clearBtn");
    if (clearBtn) {
        clearBtn.addEventListener("click", clearResults);
    }

    const autoPushSelect = document.getElementById("autoPushInterval");
    if (autoPushSelect) {
        autoPushSelect.addEventListener("change", async (e) => {
            const interval = parseInt(e.target.value);
            try {
                await chrome.runtime.sendMessage({
                    action: "setAutoPushInterval",
                    interval: interval
                });
                updateStatus(`Auto-push set to every ${interval} records`);
            } catch (error) {
                console.error("❌ Error setting auto-push interval:", error);
            }
        });
    }
});