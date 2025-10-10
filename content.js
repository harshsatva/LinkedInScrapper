let pageReadySent = false;
let isProcessingScrape = false;
let scrapeStartTime = null;
const MAX_SCRAPE_TIME = 180000; 

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    console.log(`📨 Content script received: ${request.action}`);
    
    if (request.action === "ping") {
        sendResponse({ status: "ready" });
        return true;
    }
    
    if (request.action === "scrapeProfile") {
        if (isProcessingScrape) {
            const elapsed = Date.now() - (scrapeStartTime || 0);
            
            if (elapsed > MAX_SCRAPE_TIME) {
                console.warn(`⚠️ Previous scrape timed out (${Math.floor(elapsed/1000)}s), allowing retry`);
                isProcessingScrape = false;
                scrapeStartTime = null;
            } else {
                console.warn(`⚠️ Already processing (${Math.floor(elapsed/1000)}s elapsed), ignoring duplicate`);
                sendResponse({ status: "already_processing" });
                return true;
            }
        }
        
        isProcessingScrape = true;
        scrapeStartTime = Date.now();
        sendResponse({ status: "acknowledged" });
        handleScrapeProfile()
            .then(result => {
                isProcessingScrape = false;
                scrapeStartTime = null;
                console.log("✅ Scrape completed");
            })
            .catch(error => {
                console.error("❌ Scrape failed:", error);
                isProcessingScrape = false;
                scrapeStartTime = null;
            });
        
        return true; 
    }
    
    return false;
});

function waitForLinkedInProfile(maxWait = 5000) { 
    return new Promise((resolve) => {
        const start = Date.now();
        const checkInterval = 150;

        if (document.querySelector(".pv-top-card") ||
            document.querySelector("h1") ||
            document.querySelector(".text-heading-xlarge")) {
            resolve(true);
            return;
        }

        const interval = setInterval(() => {
            const hasProfile = document.querySelector(".pv-top-card") ||
                document.querySelector("h1") ||
                document.querySelector(".text-heading-xlarge") ||
                document.querySelector(".pv-text-details__left-panel");

            if (hasProfile) {
                clearInterval(interval);
                resolve(true);
            } else if (Date.now() - start > maxWait) {
                clearInterval(interval);
                resolve(false);
            }
        }, checkInterval);
    });
}

(async () => {
    if (document.readyState === 'loading') {
        await new Promise(resolve => {
            document.addEventListener('DOMContentLoaded', resolve, { once: true });
        });
    }
    
    await new Promise(resolve => setTimeout(resolve, 2000));
    
    const sessionKey = 'linkedin_scraper_page_ready_sent';
    const currentUrl = window.location.href;
    
    try {
        const lastSent = sessionStorage.getItem(sessionKey);
        const lastSentTime = sessionStorage.getItem(sessionKey + '_time');
        
        if (lastSent === currentUrl && lastSentTime) {
            const elapsed = Date.now() - parseInt(lastSentTime);
            if (elapsed < 5000) {
                console.log("📌 pageReady already sent recently, skipping");
                return;
            }
        }
    } catch (e) {
        if (pageReadySent) {
            console.log("📌 pageReady already sent (fallback check), skipping");
            return;
        }
    }
    
    const hasContent = await waitForLinkedInProfile(5000);
    
    if (!hasContent) {
        console.warn("⚠️ LinkedIn content not found after 5s");
    }
    
    try {
        await chrome.runtime.sendMessage({
            action: "pageReady",
            url: currentUrl,
            hasContent,
            timestamp: Date.now()
        });
        
        pageReadySent = true;
        try {
            sessionStorage.setItem(sessionKey, currentUrl);
            sessionStorage.setItem(sessionKey + '_time', Date.now().toString());
        } catch (e) {
        }
        
        console.log("✅ pageReady sent successfully");
    } catch (error) {
        console.error("❌ Failed to send pageReady message:", error);
        
        setTimeout(async () => {
            try {
                await chrome.runtime.sendMessage({
                    action: "pageReady",
                    url: currentUrl,
                    hasContent,
                    timestamp: Date.now()
                });
                pageReadySent = true;
                try {
                    sessionStorage.setItem(sessionKey, currentUrl);
                    sessionStorage.setItem(sessionKey + '_time', Date.now().toString());
                } catch (e) {}
                console.log("✅ pageReady sent on retry");
            } catch (retryError) {
                console.error("❌ Retry failed:", retryError);
            }
        }, 1000);
    }
})();

function humanDelay() {
    const delay = Math.random() * 2 + 2;
    const extraPause = Math.random() < 0.2 ? Math.random() * 2 + 1.5 : 0;
    const totalDelay = delay + extraPause;

    return new Promise(resolve => {
        const mouseInterval = setInterval(() => {
            simulateMouseMovement();
        }, 1500);

        setTimeout(() => {
            clearInterval(mouseInterval);
            resolve();
        }, totalDelay * 1000);
    });
}

async function simulateHumanClicks() {
    const clickableSelectors = [
        'h1',
        '.text-body-medium',
        '.text-body-small',
        'span[aria-hidden="true"]',
        '.pv-text-details__left-panel',
        'section h2',
        'li.artdeco-list__item'
    ];

    const clickCount = Math.floor(Math.random() * 3) + 3;

    for (let i = 0; i < clickCount; i++) {
        try {
            const selector = clickableSelectors[Math.floor(Math.random() * clickableSelectors.length)];
            const elements = document.querySelectorAll(selector);

            if (elements.length > 0) {
                const randomElement = elements[Math.floor(Math.random() * elements.length)];

                const hoverEvent = new MouseEvent('mouseenter', {
                    bubbles: true,
                    cancelable: true,
                    clientX: randomElement.getBoundingClientRect().left + 10,
                    clientY: randomElement.getBoundingClientRect().top + 10
                });
                randomElement.dispatchEvent(hoverEvent);

                await new Promise(resolve => setTimeout(resolve, Math.random() * 500 + 400));

                if (randomElement.textContent && randomElement.textContent.length > 10) {
                    try {
                        const selection = window.getSelection();
                        const range = document.createRange();
                        range.selectNodeContents(randomElement);
                        selection.removeAllRanges();
                        selection.addRange(range);

                        await new Promise(resolve => setTimeout(resolve, Math.random() * 600 + 400));

                        selection.removeAllRanges();
                    } catch (e) {
                    }
                }
            }
        } catch (error) {
        }

        await new Promise(resolve => setTimeout(resolve, Math.random() * 1200 + 800));
    }
}

async function humanScrolling() {
    const scrollHeight = document.body.scrollHeight;
    const viewportHeight = window.innerHeight;
    const scrollCount = Math.floor(Math.random() * 4) + 5;

    for (let i = 0; i < scrollCount; i++) {
        const scrollPercent = Math.random() * 0.15 + 0.08;
        const currentScroll = window.pageYOffset;
        const maxScroll = scrollHeight - viewportHeight;

        let scrollTo;
        if (i === 0) {
            scrollTo = Math.min(scrollPercent * scrollHeight, maxScroll * 0.15);
        } else {
            scrollTo = Math.min(currentScroll + (scrollPercent * viewportHeight), maxScroll);
        }

        window.scrollTo({
            top: scrollTo,
            behavior: 'smooth'
        });

        const pauseTime = Math.random() * 1500 + 1200;
        await new Promise(resolve => setTimeout(resolve, pauseTime));

        if (Math.random() < 0.4 && i > 0) {
            const backScrollAmount = Math.random() * 150 + 80;
            window.scrollTo({
                top: Math.max(0, window.pageYOffset - backScrollAmount),
                behavior: 'smooth'
            });
            await new Promise(resolve => setTimeout(resolve, Math.random() * 800 + 600));
        }
    }

    if (Math.random() < 0.8) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        await new Promise(resolve => setTimeout(resolve, Math.random() * 1200 + 1000));
    }

    const finalReadingPause = Math.random() * 2000 + 1500;
    await new Promise(resolve => setTimeout(resolve, finalReadingPause));
}

function randomViewDuration(sectionType = 'default') {
    const durations = {
        'profile': [2000, 3500],
        'experience': [2500, 4000],
        'about': [2000, 3500],
        'education': [1500, 2500],
        'company': [3000, 5000],
        'default': [1500, 2500]
    };

    const [min, max] = durations[sectionType] || durations.default;
    return Math.random() * (max - min) + min;
}

async function dataExtractionPause(dataType) {
    const pauseTimes = {
        'name': [200, 500],
        'title': [300, 600],
        'company': [400, 800],
        'location': [200, 500],
        'experience': [600, 1200],
        'education': [500, 1000],
        'about': [800, 1500],
        'connections': [300, 600]
    };

    const [min, max] = pauseTimes[dataType] || [300, 600];
    const pause = Math.random() * (max - min) + min;
    await new Promise(resolve => setTimeout(resolve, pause));
}

function safeText(element) {
    try {
        return element && element.textContent ? element.textContent.trim() : "";
    } catch {
        return "";
    }
}

async function extractAboutSection() {
    let aboutText = "";
    let usedSelector = "";

    try {
        await dataExtractionPause('about');

        // 🟢 Click "See more" first
        const showMoreSelectors = [
            "a.lt-line-clamp__more",
            "a[aria-label*='see more']",
            ".lt-line-clamp__more"
        ];

        for (const selector of showMoreSelectors) {
            const btn = document.querySelector(selector);
            if (btn && btn.offsetParent !== null) {
                btn.click();
                await new Promise(resolve => setTimeout(resolve, 1000));
                break;
            }
        }

        // 🟢 Extract after expansion
        const selectorsToTry = [
            ".QIrumSVnhIphMDxwDuaVwyqblgxdHGPfI span[aria-hidden='true']",
            "div.full-width.t-14.t-normal.t-black span[aria-hidden='true']",
            ".pv-about__summary-text .lt-line-clamp__raw-line",
            ".pv-about__summary-text",
            "div[class*='full-width t-14 t-normal t-black'] span[aria-hidden='true']",
            "div[class*='full-width'] span[aria-hidden='true']",
            ".lt-line-clamp__raw-line",
            ".lt-line-clamp__line",
            ".inline-show-more-text--is-collapsed span.visually-hidden"
        ];

        function safeText(el) {
            return el ? el.innerText.trim() : "";
        }

        for (const selector of selectorsToTry) {
            const elem = document.querySelector(selector);
            const text = safeText(elem);
            if (text && text.length > 20) {
                aboutText = text;
                usedSelector = selector;
                console.log("✅ Selector used to extract About:", usedSelector);
                break;
            }
        }

        // Fallback: combine raw lines if still empty
        if (!aboutText) {
            const lines = document.querySelectorAll(".lt-line-clamp__raw-line, .lt-line-clamp__line");
            if (lines.length > 0) {
                aboutText = Array.from(lines)
                    .map(l => safeText(l))
                    .filter(Boolean)
                    .join("\n")
                    .trim();
                usedSelector = "Combined raw lines fallback";
                console.log("✅ Selector used to extract About:", usedSelector);
            }
        }

    } catch (error) {
        console.error('❌ Error extracting about:', error);
    }

    if (aboutText) {
        aboutText = aboutText
            .split("\n\n")
            .map(para => para.trim())
            .filter(Boolean)
            .join("\n\n");
    }

    return aboutText;
}


async function extractExperience() {
    const experienceData = {
        "Experience": "",
        "Current Position": ""
    };

    try {
        await dataExtractionPause('experience');

        const experienceEntries = [];
        let expItems = [];

        const anchor = document.querySelector("div#experience");
        if (anchor) {
            const section = anchor.closest("section");
            if (section) {
                const ul = section.querySelector("ul");
                if (ul) {
                    expItems = Array.from(ul.querySelectorAll("li"));
                    expItems = expItems.filter(li => {
                        return !li.classList.contains('ivm-entity-pile__img-item--stacked');
                    });
                    console.log(`✅ Found ${expItems.length} experience items`);
                }
            }
        }

        if (expItems.length === 0) {
            console.log('⚠️ No experience items found');
            return experienceData;
        }

        expItems.forEach((item, index) => {
            let role = "";
            
            const roleSelectors = [
                ".mr1.t-bold span[aria-hidden='true']",
                ".hoverable-link-text.t-bold span[aria-hidden='true']",
                "span.t-bold span[aria-hidden='true']",
                ".t-bold span[aria-hidden='true']"
            ];
            
            for (const sel of roleSelectors) {
                const el = item.querySelector(sel);
                if (el) {
                    role = safeText(el);
                    if (role) break;
                }
            }

            let companyName = "";
            const compSelectors = [
                "span.t-14.t-normal span[aria-hidden='true']",
                ".t-14.t-normal span[aria-hidden='true']"
            ];
            
            for (const sel of compSelectors) {
                const elements = item.querySelectorAll(sel);
                for (const el of elements) {
                    const txt = safeText(el);
                    if (txt && !txt.match(/(·|yr|mo|Present|Full-time|Part-time|Contract|Freelance)/i)) {
                        companyName = txt;
                        break;
                    }
                }
                if (companyName) break;
            }

            let duration = "";
            const durSelectors = [
                "span.pvs-entity__caption-wrapper[aria-hidden='true']",
                ".t-14.t-normal.t-black--light span[aria-hidden='true']",
                ".t-black--light span[aria-hidden='true']"
            ];
            
            for (const sel of durSelectors) {
                const el = item.querySelector(sel);
                if (el) {
                    const txt = safeText(el);
                    if (txt && /(yr|mo|Present|–|-|\d{4})/.test(txt)) {
                        duration = txt;
                        break;
                    }
                }
            }

            let location = "";
            const locationSpans = item.querySelectorAll(".t-14.t-normal.t-black--light span[aria-hidden='true'], .t-black--light span[aria-hidden='true']");
            for (const span of locationSpans) {
                const txt = safeText(span);
                if (txt && /(Remote|Hybrid|On-site|,)/.test(txt) && !txt.match(/(yr|mo|Present|–|-)/)) {
                    location = txt;
                    break;
                }
            }

            if (role || companyName) {
                const parts = [];
                if (role) parts.push(role);
                if (companyName) parts.push(`at ${companyName}`);
                if (duration) parts.push(`(${duration})`);
                if (location) parts.push(`[${location}]`);

                const entry = parts.join(" ");
                experienceEntries.push(entry);

                if (index === 0) {
                    experienceData["Current Position"] = entry;
                }
            }
        });

        if (experienceEntries.length > 0) {
            experienceData["Experience"] = experienceEntries.join("\n");
        }

    } catch (error) {
        console.error('❌ Error extracting experience:', error);
    }

    return experienceData;
}

async function extractEducation() {
    let educationEntries = [];
    try {
        await dataExtractionPause('education');

        const anchor = document.querySelector("div#education.pv-profile-card__anchor");
        let eduItems = [];

        if (anchor) {
            const section = anchor.closest("section");
            if (section) {
                const ul = section.querySelector("ul");
                if (ul) {
                    eduItems = ul.querySelectorAll("li.artdeco-list__item, li");
                }
            }
        }

        if (eduItems.length === 0) {
            const selectors = [
                "section[data-section='education'] ul li",
                ".education-section li",
                ".pv-profile-section.education-section ul li"
            ];
            for (const selector of selectors) {
                const items = document.querySelectorAll(selector);
                if (items.length > 0) {
                    eduItems = items;
                    break;
                }
            }
        }

        if (eduItems.length === 0) {
            return "";
        }

        eduItems.forEach((item) => {
            let degree = safeText(
                item.querySelector("span.t-bold span[aria-hidden='true']") ||
                item.querySelector(".pv-education-entity__degree")
            );
            let institution = safeText(
                item.querySelector("span.t-14.t-normal span[aria-hidden='true']") ||
                item.querySelector(".pv-education-entity__school-name")
            );
            let duration = safeText(
                item.querySelector("span.t-14.t-normal.t-black--light span[aria-hidden='true']") ||
                item.querySelector(".pv-education-entity__dates")
            );

            const entry = [degree, institution, duration].filter(Boolean).join(" · ");
            if (entry) {
                educationEntries.push(entry);
            }
        });
    } catch (error) {
        console.error('❌ Error extracting education:', error);
    }

    return educationEntries.join("\n");
}

function formatProfileUrl(url) {
    if (!url) return "";
    let cleanUrl = url.split('?')[0];
    cleanUrl = cleanUrl.split('/details/')[0];
    cleanUrl = cleanUrl.replace(/\/$/, "").replace(/^https:\/\//i, "http://");
    return cleanUrl;
}

async function extractFollowersAndConnections() {
    console.log('🔍 Starting extractFollowersAndConnections...');
    const data = {
        followers: "",
        connections: ""
    };

    try {
        await dataExtractionPause('connections');

        const topCard = document.querySelector('.pv-text-details__left-panel, .ph5, [class*="pv-text-details"]');
        let list = null;
        
        if (topCard) {
            const lists = topCard.querySelectorAll('ul');
            for (const ul of lists) {
                const text = ul.textContent.toLowerCase();
                if ((text.includes('follower') || text.includes('connection')) && 
                    ul.querySelectorAll('li').length < 10) {
                    list = ul;
                    console.log('✅ Found list using semantic search');
                    break;
                }
            }
        }

        if (!list) {
            console.log('❌ Followers/Connections list not found');
            return data;
        }

        const allLiItems = list.querySelectorAll('li');
        console.log(`📊 Found ${allLiItems.length} list items`);

        allLiItems.forEach((li) => {
            const text = li.textContent.trim().toLowerCase();
            const boldSpan = li.querySelector('span.t-bold, .t-bold, span[class*="bold"]');

            if (boldSpan) {
                const value = boldSpan.textContent.trim();

                if (text.includes('follower')) {
                    data.followers = value;
                    console.log(`  ✅ Followers: ${value}`);
                } else if (text.includes('connection')) {
                    data.connections = value;
                    console.log(`  ✅ Connections: ${value}`);
                }
            }
        });

    } catch (error) {
        console.error("❌ Error extracting followers/connections:", error);
    }

    return data;
}

async function extractSkills() {
    console.log('🔍 Starting extractSkills...');
    const skillsData = [];
    const originalUrl = window.location.href;

    try {
        await dataExtractionPause('skills');

        const showAllBtn = Array.from(document.querySelectorAll('a.optional-action-target-wrapper, a[href*="details/skills"]'))
            .find(a => {
                const text = a.textContent.trim().toLowerCase();
                return text.includes('show all') && text.includes('skill');
            });

        if (!showAllBtn) {
            console.log("❌ Show All Skills button not found");
            return "";
        }

        await new Promise(resolve => setTimeout(resolve, Math.random() * 800 + 600));
        showAllBtn.click();

        await new Promise(resolve => setTimeout(resolve, 3000));

        const skillItems = document.querySelectorAll('li.pvs-list__paged-list-item, li[class*="pvs-list"]');

        if (skillItems.length === 0) {
            console.log("❌ No skills found");
            await safeNavigateBack(originalUrl);
            return "";
        }

        console.log(`✅ Found ${skillItems.length} skills`);

        await slowScrollThroughSkills();

        skillItems.forEach((item, index) => {
            const skillLink = item.querySelector('a[data-field="skill_page_skill_topic"], a[href*="/details/skills/"]');
            const skillName = skillLink?.querySelector('div.t-bold span[aria-hidden="true"], .t-bold span')?.textContent.trim();
            const endorsementEl = item.querySelector('div.t-14 span[aria-hidden="true"], .t-14 span');
            const endorsements = endorsementEl?.textContent.trim() || "0";

            if (skillName) {
                skillsData.push(`${skillName} (${endorsements})`);
            }
        });

        console.log(`✅ Extracted ${skillsData.length} skills`);

        await new Promise(resolve => setTimeout(resolve, Math.random() * 2000 + 6000));
        await safeNavigateBack(originalUrl);

    } catch (error) {
        console.error("❌ Error extracting skills:", error);
        await safeNavigateBack(originalUrl);
    }

    return skillsData.join(" | ");
}

async function slowScrollThroughSkills() {
    const scrollCount = Math.floor(Math.random() * 3) + 4;

    for (let i = 0; i < scrollCount; i++) {
        const scrollTo = window.pageYOffset + (window.innerHeight * 0.3);
        window.scrollTo({ top: scrollTo, behavior: 'smooth' });
        await new Promise(resolve => setTimeout(resolve, Math.random() * 1200 + 1000));
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
    await new Promise(resolve => setTimeout(resolve, 1000));
}

async function safeNavigateBack(originalUrl) {
    console.log('🔙 Safe navigate back...');
    
    try {
        const backButtonSelectors = [
            'button[aria-label="Back to the main profile page"]',
            'button[aria-label*="Back"]',
            'button.artdeco-button--circle[aria-label*="Back"]'
        ];

        let backButton = null;
        for (const selector of backButtonSelectors) {
            backButton = document.querySelector(selector);
            if (backButton) break;
        }

        if (!backButton) {
            const svgUse = document.querySelector('svg use[href="#arrow-left-medium"]');
            if (svgUse) {
                backButton = svgUse.closest('button');
            }
        }

        if (backButton) {
            backButton.click();
            await new Promise(resolve => setTimeout(resolve, 2500));
        } else {
            console.log("⚠️ Back button not found, using history.back()");
            window.history.back();
            await new Promise(resolve => setTimeout(resolve, 2500));
        }

        await new Promise(resolve => setTimeout(resolve, 1000));
        if (!window.location.href.includes('/in/')) {
            console.log("⚠️ Not on profile, forcing navigation");
            window.location.href = originalUrl;
            await new Promise(resolve => setTimeout(resolve, 3000));
        }

    } catch (error) {
        console.error("❌ Navigate back failed, forcing reload:", error);
        window.location.href = originalUrl;
        await new Promise(resolve => setTimeout(resolve, 3000));
    }
}

async function extractInterests() {
    console.log('🔍 Starting extractInterests...');
    const interestsData = {
        companies: [],
        groups: [],
        newsletters: [],
        schools: []
    };

    try {
        await dataExtractionPause('interests');

        const interestsSection = document.querySelector('div#interests, section[data-section="interests"]');
        if (!interestsSection) {
            console.log("❌ Interests section not found");
            return "";
        }

        interestsSection.scrollIntoView({ behavior: 'smooth', block: 'center' });
        await new Promise(resolve => setTimeout(resolve, 2000));

        const interestsButtons = Array.from(document.querySelectorAll('a.optional-action-target-wrapper'))
            .filter(link => {
                const text = link.textContent.trim().toLowerCase();
                return text.includes('show all') && (
                    text.includes('companies') ||
                    text.includes('groups') ||
                    text.includes('newsletters') ||
                    text.includes('schools')
                );
            });

        if (interestsButtons.length === 0) {
            console.log("❌ No interests buttons found");
            return "";
        }

        const firstButton = interestsButtons[0];
        await new Promise(resolve => setTimeout(resolve, Math.random() * 800 + 600));
        firstButton.click();
        await new Promise(resolve => setTimeout(resolve, 3000));

        function extractTabData(tabPanel, category) {
            if (!tabPanel) return;

            const items = tabPanel.querySelectorAll('.artdeco-list__item, li[class*="list__item"]');
            if (items.length === 0) return;

            const data = [];
            items.forEach((item) => {
                const nameElement = item.querySelector('.t-bold span[aria-hidden="true"], .t-bold span');
                const followerCountElement = item.querySelector('.pvs-entity__caption-wrapper, [class*="caption-wrapper"]');

                if (nameElement) {
                    const name = nameElement.textContent.trim();
                    const followerCount = followerCountElement ? followerCountElement.textContent.trim() : '';
                    data.push(followerCount ? `${name} (${followerCount})` : name);
                }
            });

            interestsData[category] = data;
            console.log(`✅ Extracted ${data.length} ${category}`);
        }

        await slowScrollThroughModal();

        const tabPanels = document.querySelectorAll('.artdeco-tabpanel, [role="tabpanel"]');
        tabPanels.forEach((panel) => {
            const ariaLabelledBy = panel.getAttribute('aria-labelledby');
            const tabButton = document.getElementById(ariaLabelledBy);
            
            if (tabButton) {
                const tabText = tabButton.textContent.trim().toLowerCase();
                
                if (tabText.includes('voice')) {
                } else if (tabText.includes('compan')) {
                    extractTabData(panel, 'companies');
                } else if (tabText.includes('group')) {
                    extractTabData(panel, 'groups');
                } else if (tabText.includes('newsletter')) {
                    extractTabData(panel, 'newsletters');
                } else if (tabText.includes('school')) {
                    extractTabData(panel, 'schools');
                }
            }
        });

        await new Promise(resolve => setTimeout(resolve, Math.random() * 2000 + 4000));

        const closeBtn = document.querySelector('button[data-test-modal-close-btn], button[aria-label*="Dismiss"]');
        if (closeBtn) {
            closeBtn.click();
        } else {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27 }));
        }

        await new Promise(resolve => setTimeout(resolve, 1000));

    } catch (error) {
        console.error("❌ Error extracting interests:", error);
    }

    const formatted = [];
    if (interestsData.companies.length > 0) formatted.push(`Companies: ${interestsData.companies.join(', ')}`);
    if (interestsData.groups.length > 0) formatted.push(`Groups: ${interestsData.groups.join(', ')}`);
    if (interestsData.newsletters.length > 0) formatted.push(`Newsletters: ${interestsData.newsletters.join(', ')}`);
    if (interestsData.schools.length > 0) formatted.push(`Schools: ${interestsData.schools.join(', ')}`);

    return formatted.join(" | ");
}

async function slowScrollThroughModal() {
    const modal = document.querySelector('.artdeco-modal__content, [role="dialog"]');
    if (!modal) return;

    const scrollCount = Math.floor(Math.random() * 3) + 3;

    for (let i = 0; i < scrollCount; i++) {
        const scrollTo = modal.scrollTop + (modal.clientHeight * 0.3);
        modal.scrollTo({ top: scrollTo, behavior: 'smooth' });
        await new Promise(resolve => setTimeout(resolve, Math.random() * 1200 + 1000));
    }

    modal.scrollTo({ top: 0, behavior: 'smooth' });
    await new Promise(resolve => setTimeout(resolve, 1000));
}

async function extractLinkedInProfile() {
    console.log('🎯 ============ STARTING PROFILE EXTRACTION ============');

    const profileUrl = formatProfileUrl(window.location.href);
    console.log(`📌 Profile URL: ${profileUrl}`);

    const data = {
        "Name": "",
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
        "Profile Url": profileUrl
    };

    try {
        console.log('📝 Extracting Name...');
        await dataExtractionPause('name');
        const nameSelectors = ["h1", "div.text-heading-xlarge", "h1.text-heading-xlarge"];
        for (const selector of nameSelectors) {
            const nameElem = document.querySelector(selector);
            const name = safeText(nameElem);
            if (name && name.length > 1) {
                data["Name"] = name;
                console.log(`✅ Name: ${name}`);
                break;
            }
        }

        console.log('📝 Extracting Designation...');
        await dataExtractionPause('title');
        const headlineSelectors = [
            "div.text-body-medium.break-words",
            "div.ph5 div.text-body-medium",
            ".pv-text-details__left-panel .text-body-medium",
            "[class*='text-body-medium']"
        ];
        for (const selector of headlineSelectors) {
            const headlineElem = document.querySelector(selector);
            const designation = safeText(headlineElem);
            if (designation && designation.length > 1) {
                data["Designation"] = designation;
                console.log(`✅ Designation: ${designation}`);
                break;
            }
        }

        console.log('📝 Extracting Location...');
        await dataExtractionPause('location');
        const locationSelectors = [
            "span.text-body-small.inline.t-black--light.break-words",
            ".pv-text-details__left-panel .pb2 .text-body-small",
            "div.ph5 span.text-body-small",
            "[class*='text-body-small'][class*='black--light']"
        ];
        for (const selector of locationSelectors) {
            const locationElem = document.querySelector(selector);
            const location = safeText(locationElem);
            if (location && location.length > 1) {
                data["Location"] = location;
                const parts = location.split(",").map(p => p.trim());
                if (parts.length === 3) {
                    data["City"] = parts[0];
                    data["State"] = parts[1];
                    data["Country"] = parts[2];
                } else if (parts.length === 2) {
                    data["City"] = parts[0];
                    data["Country"] = parts[1];
                } else if (parts.length === 1) {
                    data["Country"] = parts[0];
                }
                console.log(`✅ Location: ${location}`);
                break;
            }
        }

        const followersConnections = await extractFollowersAndConnections();
        data["Followers"] = followersConnections.followers;
        data["Connections"] = followersConnections.connections;

        console.log('📝 Extracting About...');
        await new Promise(resolve => setTimeout(resolve, randomViewDuration('about')));
        data["About"] = await extractAboutSection();
        if (data["About"]) {
            console.log(`✅ About extracted`);
        }
        
        console.log('📝 Extracting Experience...');
        await new Promise(resolve => setTimeout(resolve, randomViewDuration('experience')));
        const experienceData = await extractExperience();
        if (experienceData["Experience"]) {
            data["Experience"] = experienceData["Experience"];
            console.log(`✅ Experience extracted`);
        }
        if (experienceData["Current Position"]) {
            data["Current Position"] = experienceData["Current Position"];
        } else if (data["Designation"]) {
            data["Current Position"] = data["Designation"];
        }

        console.log('📝 Extracting Education...');
        await new Promise(resolve => setTimeout(resolve, randomViewDuration('education')));
        data["Education"] = await extractEducation();
        if (data["Education"]) {
            console.log(`✅ Education extracted`);
        }

        await new Promise(resolve => setTimeout(resolve, randomViewDuration('default')));
        data["Skills"] = await extractSkills();

        await new Promise(resolve => setTimeout(resolve, randomViewDuration('default')));
        data["Interests"] = await extractInterests();

        

    } catch (error) {
        console.error('❌ Critical error in extraction:', error);
    }

    return data;
}

function simulateMouseMovement() {
    if (Math.random() < 0.9) {
        const event = new MouseEvent('mousemove', {
            clientX: Math.random() * window.innerWidth,
            clientY: Math.random() * window.innerHeight
        });
        document.dispatchEvent(event);
    }
}

async function waitForDOMToSettle() {
    const baseWait = 5000 + (Math.random() * 1500);
    console.log(`🕐 Waiting ${Math.round(baseWait / 1000)}s for DOM to settle...`);

    await new Promise(resolve => setTimeout(resolve, baseWait));

    const maxRetries = 10;
    let retries = 0;

    while (retries < maxRetries) {
        const criticalElements = [
            document.querySelector("h1"),
            document.querySelector(".text-heading-xlarge"),
            document.querySelector(".text-body-medium"),
            document.querySelector(".pv-text-details__left-panel")
        ];

        const loadedElements = criticalElements.filter(el => el !== null);

        if (loadedElements.length >= 2) {
            console.log(`✅ DOM settled - ${loadedElements.length} critical elements found`);
            break;
        }

        console.log(`⏳ DOM loading... retry ${retries + 1}/${maxRetries}`);
        await new Promise(resolve => setTimeout(resolve, 500));
        retries++;
    }

    const finalBuffer = Math.random() * 800 + 600;
    await new Promise(resolve => setTimeout(resolve, finalBuffer));
}

async function handleScrapeProfile() {
    console.log("🎯 handleScrapeProfile started");
    
    try {
        await waitForDOMToSettle();

        const initialDelay = 1000 + (Math.random() * 1000);
        console.log(`⏳ Initial delay: ${Math.round(initialDelay / 1000)}s`);
        await new Promise(resolve => setTimeout(resolve, initialDelay));

        console.log(`📜 Human scrolling...`);
        await humanScrolling();

        console.log(`🖱️ Human clicks...`);
        await simulateHumanClicks();

        console.log(`⏸️ Human delay...`);
        await humanDelay();

        if (Math.random() < 0.4) {
            const sections = document.querySelectorAll('section[data-section]');
            if (sections.length > 0) {
                const randomSection = sections[Math.floor(Math.random() * sections.length)];
                randomSection.dispatchEvent(new Event('mouseenter'));
                await new Promise(resolve => setTimeout(resolve, Math.random() * 600 + 400));
            }
        }

        console.log(`📊 Extracting profile data...`);
        const profile = await extractLinkedInProfile();

        console.log(`⏳ Final delay...`);
        await new Promise(resolve => setTimeout(resolve, Math.random() * 1000 + 800));

        const columnOrder = [
            "Name", "Designation", "Current Position", "Location", "City", "State", "Country",
            "Followers", "Connections", "Experience", "Education", "Skills", "Interests", "About", "Profile Url"
        ];
        const orderedProfile = {};
        for (const col of columnOrder) {
            orderedProfile[col] = profile[col] || "";
        }

        // ============================================
        // CRITICAL: Verify background script is alive
        // ============================================
        console.log(`🔍 Verifying background script connection...`);
        
        let backgroundAlive = false;
        let verifyAttempts = 0;
        const maxVerifyAttempts = 5;
        
        while (!backgroundAlive && verifyAttempts < maxVerifyAttempts) {
            try {
                const statusResponse = await Promise.race([
                    chrome.runtime.sendMessage({ action: "getScrapeStatus" }),
                    new Promise((_, reject) => 
                        setTimeout(() => reject(new Error('Status check timeout')), 3000)
                    )
                ]);
                
                if (statusResponse && statusResponse.status) {
                    backgroundAlive = true;
                    console.log(`✅ Background script is alive (state: ${statusResponse.status})`);
                } else {
                    throw new Error('Invalid status response');
                }
            } catch (error) {
                verifyAttempts++;
                console.warn(`⚠️ Background verification attempt ${verifyAttempts}/${maxVerifyAttempts} failed:`, error);
                
                if (verifyAttempts < maxVerifyAttempts) {
                    const backoffDelay = Math.min(1000 * Math.pow(2, verifyAttempts), 5000);
                    console.log(`⏳ Waiting ${backoffDelay}ms before retry...`);
                    await new Promise(resolve => setTimeout(resolve, backoffDelay));
                }
            }
        }
        
        if (!backgroundAlive) {
            console.error(`❌ Background script not responding after ${maxVerifyAttempts} attempts`);
            console.error(`❌ Cannot deliver profile data. This profile will be lost.`);
            return { status: "error", message: "Background script unresponsive" };
        }

        // ============================================
        // NOW send the actual profile data
        // ============================================
        console.log(`📤 Sending profile data to background...`);
        
        let messageSent = false;
        let sendAttempts = 0;
        const maxSendAttempts = 5;

        while (!messageSent && sendAttempts < maxSendAttempts) {
            try {
                console.log(`📤 Send attempt ${sendAttempts + 1}/${maxSendAttempts}...`);
                
                const response = await Promise.race([
                    chrome.runtime.sendMessage({
                        action: "profileScraped",
                        profile: orderedProfile,
                        url: window.location.href
                    }),
                    new Promise((_, reject) => 
                        setTimeout(() => reject(new Error('Send timeout')), 5000)
                    )
                ]);

                console.log(`📥 Background response:`, response);

                if (response && (response.status === "received" || response.status === "ignored")) {
                    messageSent = true;
                    console.log(`✅ Profile successfully delivered to background (${response.status})`);
                } else {
                    console.warn(`⚠️ Unexpected response:`, response);
                    sendAttempts++;
                    if (sendAttempts < maxSendAttempts) {
                        await new Promise(resolve => setTimeout(resolve, 1000 * sendAttempts));
                    }
                }
            } catch (error) {
                sendAttempts++;
                console.error(`❌ Send attempt ${sendAttempts} failed:`, error);
                
                if (sendAttempts < maxSendAttempts) {
                    const backoffDelay = Math.min(1000 * Math.pow(2, sendAttempts), 5000);
                    console.log(`⏳ Retrying in ${backoffDelay}ms...`);
                    await new Promise(resolve => setTimeout(resolve, backoffDelay));
                } else {
                    console.error(`❌ All send attempts exhausted`);
                    
                    // Last resort: try to signal error
                    try {
                        await chrome.runtime.sendMessage({
                            action: "scrapeError",
                            error: "Failed to deliver profile data after multiple retries"
                        });
                    } catch (finalError) {
                        console.error(`❌ Could not even send error signal:`, finalError);
                    }
                }
            }
        }

        if (!messageSent) {
            console.error(`❌ CRITICAL: Profile data could not be delivered!`);
            return { status: "error", message: "Failed to deliver profile data" };
        }

        console.log(`✅ Profile extraction and delivery completed successfully`);
        return { status: "success", messageSent: true };

    } catch (error) {
        console.error("❌ Scrape error:", error);
        
        // Try to send error profile
        let errorSent = false;
        let errorRetries = 0;
        
        while (!errorSent && errorRetries < 3) {
            try {
                await Promise.race([
                    chrome.runtime.sendMessage({
                        action: "profileScraped",
                        profile: {
                            "Name": `ERROR: ${error.message}`,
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
                            "Profile Url": window.location.href
                        },
                        url: window.location.href
                    }),
                    new Promise((_, reject) => 
                        setTimeout(() => reject(new Error('Error send timeout')), 3000)
                    )
                ]);
                errorSent = true;
            } catch (err) {
                errorRetries++;
                console.error(`❌ Failed to send error (attempt ${errorRetries}):`, err);
                if (errorRetries < 3) {
                    await new Promise(resolve => setTimeout(resolve, 1000 * errorRetries));
                }
            }
        }

        return { status: "error", message: error.message };
    }
}