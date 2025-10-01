let pageReadySent = false;
let isProcessingScrape = false;

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    console.log(`📨 Content script received: ${request.action}`);
    
    if (request.action === "ping") {
        sendResponse({ status: "ready" });
        return true;
    }
    
    if (request.action === "scrapeProfile") {
        if (isProcessingScrape) {
            console.warn("⚠️ Already processing a scrape, ignoring duplicate request");
            sendResponse({ status: "already_processing" });
            return true;
        }
        
        isProcessingScrape = true;
        handleScrapeProfile(sendResponse);
        return true; // Keep channel open
    }
    
    return false;
});

const MIN_DELAY_SECONDS = 5;
const MAX_DELAY_SECONDS = 10;

function waitForLinkedInProfile(maxWait = 4000) {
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
    if (pageReadySent) {
        console.log("📌 pageReady already sent, skipping");
        return;
    }
    
    const hasContent = await waitForLinkedInProfile(4000);
    
    if (!hasContent) {
        console.warn("⚠️ LinkedIn content not found after 4s");
    }
    
    pageReadySent = true;

    try {
        await chrome.runtime.sendMessage({
            action: "pageReady",
            url: window.location.href,
            hasContent
        });
        console.log("✅ pageReady sent successfully");
    } catch (error) {
        console.error("❌ Failed to send pageReady message:", error);
        pageReadySent = false; // Reset on failure
        
        // Retry once after 1 second
        setTimeout(async () => {
            try {
                await chrome.runtime.sendMessage({
                    action: "pageReady",
                    url: window.location.href,
                    hasContent
                });
                pageReadySent = true;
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

async function smartHumanBehavior() {
    if (Math.random() < 0.6) {
        return 'quick';
    } else {
        return 'detailed';
    }
}

async function simulateHumanClicks() {
    const clickableSelectors = [
        'h1',
        '.text-body-medium',
        '.text-body-small',
        'span[aria-hidden="true"]',
        '.pv-text-details__left-panel',
        '.artdeco-button',
        'section h2',
        '.pv-about-section',
        'li.artdeco-list__item'
    ];

    const clickCount = Math.floor(Math.random() * 3) + 3;

    for (let i = 0; i < clickCount; i++) {
        try {
            const selector = clickableSelectors[Math.floor(Math.random() * clickableSelectors.length)];
            const elements = document.querySelectorAll(selector);

            if (elements.length > 0) {
                const randomElement = elements[Math.floor(Math.random() * elements.length)];

                if (!randomElement.classList.contains('artdeco-button')) {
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
    const duration = Math.random() * (max - min) + min;

    return duration;
}

async function betweenProfilesDelay() {
    const delay = Math.random() * 1500 + 1200;

    if (Math.random() < 0.2) {
        await new Promise(resolve => setTimeout(resolve, Math.random() * 1500 + 1000));
    }

    await new Promise(resolve => setTimeout(resolve, delay));
}

async function dataExtractionPause(dataType) {
    const pauseTimes = {
        'name': [200, 500],
        'title': [300, 600],
        'company': [400, 800],
        'location': [200, 500],
        'experience': [600, 1200],
        'education': [500, 1000],
        'about': [800, 1500]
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

function waitForElement(selector, timeout = 2000) {
    return new Promise((resolve, reject) => {
        const element = document.querySelector(selector);
        if (element) {
            resolve(element);
            return;
        }

        const observer = new MutationObserver(() => {
            const element = document.querySelector(selector);
            if (element) {
                observer.disconnect();
                resolve(element);
            }
        });

        observer.observe(document.body, {
            childList: true,
            subtree: true
        });

        setTimeout(() => {
            observer.disconnect();
            reject(new Error(`Element ${selector} not found within ${timeout}ms`));
        }, timeout);
    });
}

async function extractAboutSection() {
    let aboutText = "";

    try {
        await dataExtractionPause('about');

        const hiddenElem = document.querySelector(
            ".inline-show-more-text--is-collapsed span.visually-hidden"
        );
        if (hiddenElem) {
            aboutText = safeText(hiddenElem);
        }

        if (!aboutText) {
            const showMoreSelectors = [
                ".pv-about-section a.lt-line-clamp__more",
                "a.lt-line-clamp__more",
                "a[aria-label*='see more']",
                ".lt-line-clamp__more"
            ];

            for (const selector of showMoreSelectors) {
                try {
                    const btn = document.querySelector(selector);
                    if (btn && btn.offsetParent !== null) {
                        btn.click();
                        await new Promise(resolve => setTimeout(resolve, 800));
                        break;
                    }
                } catch (e) {
                    continue;
                }
            }

            const textSelectors = [
                ".pv-about__summary-text .lt-line-clamp__raw-line",
                "div.full-width.t-14.t-normal.t-black span[aria-hidden='true']",
                ".pv-about__summary-text",
                "div[class*='full-width t-14 t-normal t-black'] span[aria-hidden='true']",
                "div.qmdGMKYuIypnxyEHNTIvfxuATDBMXQom span[aria-hidden='true']",
                "div.FwOlsjQqkKryZHlZOACWZtVIHRMuhoM span"
            ];

            for (const selector of textSelectors) {
                try {
                    const elem = document.querySelector(selector);
                    const text = safeText(elem);
                    if (text && text.length > 20) {
                        aboutText = text;
                        break;
                    }
                } catch (e) {
                    continue;
                }
            }

            if (!aboutText) {
                try {
                    const lines = document.querySelectorAll(
                        ".lt-line-clamp__raw-line, .lt-line-clamp__line"
                    );
                    if (lines.length > 0) {
                        aboutText = Array.from(lines)
                            .map(l => safeText(l))
                            .filter(text => text)
                            .join("\n")
                            .trim();
                    }
                } catch (e) {
                }
            }
        }
    } catch (error) {
    }

    if (aboutText) {
        aboutText = aboutText
            .split("\n\n")
            .map(para => para.trim())
            .filter(para => para)
            .join("\n\n");
    }

    return aboutText;
}

async function extractExperience() {
    const experienceData = {
        "Experience": "",
        "Current Position": "",
        "Current Company URL": ""
    };

    try {
        await dataExtractionPause('experience');

        const experienceEntries = [];
        let expItems = [];

        // Find experience section using the anchor
        const anchor = document.querySelector("div#experience");
        if (anchor) {
            const section = anchor.closest("section");
            if (section) {
                // Get the first UL in the section (don't rely on obfuscated classes)
                const ul = section.querySelector("ul");
                if (ul) {
                    // Get all LI elements
                    expItems = Array.from(ul.querySelectorAll("li"));
                    
                    // Filter to only keep actual experience items (not nested items like entity piles)
                    expItems = expItems.filter(li => {
                        // Exclude nested items that are part of entity piles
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
            
            // Try multiple selectors for role/title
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
                    if (role) {
                        console.log(`  ✅ Role: ${role}`);
                        break;
                    }
                }
            }

            let companyName = "";
            
            // Try multiple selectors for company
            const compSelectors = [
                "span.t-14.t-normal span[aria-hidden='true']",
                ".t-14.t-normal span[aria-hidden='true']"
            ];
            
            for (const sel of compSelectors) {
                const elements = item.querySelectorAll(sel);
                for (const el of elements) {
                    const txt = safeText(el);
                    // Skip duration indicators and employment types
                    if (txt && !txt.match(/(·|yr|mo|Present|Full-time|Part-time|Contract|Freelance)/i)) {
                        companyName = txt;
                        console.log(`  ✅ Company: ${companyName}`);
                        break;
                    }
                }
                if (companyName) break;
            }

            // Extract company URL for first position only
            if (index === 0) {
                const companyLink = item.querySelector('a[data-field="experience_company_logo"]');
                if (companyLink) {
                    const companyUrl = companyLink.getAttribute('href');
                    if (companyUrl) {
                        experienceData["Current Company URL"] = companyUrl.startsWith('http') ?
                            companyUrl : `https://www.linkedin.com${companyUrl}`;
                        console.log(`  ✅ Current Company URL: ${experienceData["Current Company URL"]}`);
                    }
                }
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
                        console.log(`  ✅ Duration: ${duration}`);
                        break;
                    }
                }
            }

            let location = "";
            const locationSpans = item.querySelectorAll(".t-14.t-normal.t-black--light span[aria-hidden='true'], .t-black--light span[aria-hidden='true']");
            for (const span of locationSpans) {
                const txt = safeText(span);
                // Match location patterns
                if (txt && /(Remote|Hybrid|On-site|United States|United Kingdom|India|Canada|Australia|,)/.test(txt) && !txt.match(/(yr|mo|Present|–|-)/)) {
                    location = txt;
                    console.log(`  ✅ Location: ${location}`);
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
                console.log(`  ✅ Entry: ${entry}`);

                if (index === 0) {
                    experienceData["Current Position"] = entry;
                }
            } else {
                console.log(`  ⚠️ Skipping item ${index + 1} - no role or company found`);
            }
        });

        if (experienceEntries.length > 0) {
            experienceData["Experience"] = experienceEntries.join("\n");
            console.log(`✅ Total experience entries: ${experienceEntries.length}`);
        } else {
            console.log('⚠️ No valid experience entries created');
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

        eduItems.forEach((item, index) => {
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
    }

    return educationEntries.join("\n");
}

function formatProfileUrl(url) {
    if (!url) return "";

    let cleanUrl = url.split('?')[0];
    cleanUrl = cleanUrl.split('/details/')[0];

    cleanUrl = cleanUrl.replace(/\/$/, "").replace(/^https:\/\//i, "http://");

    console.log(`🔗 Formatted URL: ${url} → ${cleanUrl}`);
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

        // Method 1: Try the specific list class (less reliable due to obfuscation)
        let list = document.querySelector('ul.FjiHBMZcXkqkYaWJqbNwtUZWOdHTqmyZnYrnTY');
        
        // Method 2: Find by location - it's in the top card near the name
        if (!list) {
            console.log('⚠️ Trying alternative selector for followers/connections...');
            
            // Look for lists in the top profile card section
            const topCard = document.querySelector('.pv-text-details__left-panel, .ph5');
            if (topCard) {
                const lists = topCard.querySelectorAll('ul');
                // Find the list that contains follower/connection text
                for (const ul of lists) {
                    const text = ul.textContent.toLowerCase();
                    if (text.includes('follower') || text.includes('connection')) {
                        list = ul;
                        console.log('✅ Found list using alternative method');
                        break;
                    }
                }
            }
        }

        // Method 3: Most generic - find any UL with follower/connection text
        if (!list) {
            console.log('⚠️ Trying most generic selector...');
            const allLists = document.querySelectorAll('ul');
            for (const ul of allLists) {
                const text = ul.textContent.toLowerCase();
                // Must contain both indicators and be relatively short (not a long content list)
                if ((text.includes('follower') || text.includes('connection')) && 
                    ul.querySelectorAll('li').length < 10) {
                    list = ul;
                    console.log('✅ Found list using generic method');
                    break;
                }
            }
        }

        if (!list) {
            console.log('❌ Followers/Connections list not found');
            return data;
        }
        
        console.log('✅ Found followers/connections list');

        const allLiItems = list.querySelectorAll('li');
        console.log(`📊 Found ${allLiItems.length} list items`);

        allLiItems.forEach((li, index) => {
            const text = li.textContent.trim().toLowerCase();
            
            // Find the bold number (the count)
            const boldSpan = li.querySelector('span.t-bold, .t-bold');

            if (boldSpan) {
                const value = boldSpan.textContent.trim();
                console.log(`  📌 LI ${index}: "${text.substring(0, 50)}..." | Bold value: "${value}"`);

                if (text.includes('follower')) {
                    data.followers = value;
                    console.log(`  ✅ Followers extracted: ${value}`);
                } else if (text.includes('connection')) {
                    data.connections = value;
                    console.log(`  ✅ Connections extracted: ${value}`);
                }
            }
        });

        console.log('📋 Final followers/connections data:', data);

    } catch (error) {
        console.error("❌ Error extracting followers/connections:", error);
    }

    return data;
}

async function extractSkills() {
    console.log('🔍 Starting extractSkills...');
    const skillsData = [];

    try {
        await dataExtractionPause('skills');

        const showAllBtn = Array.from(document.querySelectorAll('a.optional-action-target-wrapper'))
            .find(a => a.textContent.trim().startsWith('Show all') && a.textContent.includes('skills'));

        if (!showAllBtn) {
            console.log("❌ Show All Skills button not found");
            return "";
        }
        console.log('✅ Found "Show all skills" button');

        await new Promise(resolve => setTimeout(resolve, Math.random() * 800 + 600));
        showAllBtn.click();
        console.log("✅ Clicked 'Show all skills' button");

        const waitForSkills = () => {
            return new Promise((resolve) => {
                const maxWait = 6000;
                const startTime = Date.now();
                const interval = setInterval(() => {
                    const skillItems = document.querySelectorAll('li.pvs-list__paged-list-item');
                    if (skillItems.length > 0) {
                        clearInterval(interval);
                        console.log(`✅ Skills loaded after ${Date.now() - startTime}ms`);
                        resolve(skillItems);
                    } else if (Date.now() - startTime > maxWait) {
                        clearInterval(interval);
                        console.log('⏱️ Timeout waiting for skills');
                        resolve([]);
                    }
                }, 500);
            });
        };

        const skillItems = await waitForSkills();

        if (skillItems.length === 0) {
            console.log("❌ No skills found after waiting");
            await navigateBackToProfile();
            return "";
        }

        console.log(`✅ Found ${skillItems.length} skills`);

        await slowScrollThroughSkills();

        skillItems.forEach((item, index) => {
            const skillLink = item.querySelector('a[data-field="skill_page_skill_topic"]');
            const skillName = skillLink?.querySelector('div.t-bold span[aria-hidden="true"]')?.textContent.trim();
            const endorsementEl = item.querySelector('div.t-14 span[aria-hidden="true"]');
            const endorsements = endorsementEl?.textContent.trim() || "0";

            if (skillName) {
                skillsData.push(`${skillName} (${endorsements})`);
                if (index < 3) {
                    console.log(`  📌 Skill ${index + 1}: ${skillName} - ${endorsements}`);
                }
            } else {
                console.log(`  ⚠️ Skill ${index + 1}: Name not found`);
            }
        });

        console.log(`✅ Extracted ${skillsData.length} skills successfully`);

        console.log('⏳ Waiting 6-8 seconds on skills page...');
        await new Promise(resolve => setTimeout(resolve, Math.random() * 2000 + 6000));
        console.log('✅ Wait completed');

        console.log('🔙 Navigating back to profile...');
        await navigateBackToProfile();

    } catch (error) {
        console.error("❌ Error extracting skills:", error);
        try {
            await navigateBackToProfile();
        } catch (backError) {
            console.error("❌ Failed to navigate back:", backError);
        }
    }

    console.log(`📋 Final skills data: ${skillsData.length} skills extracted`);
    return skillsData.join(" | ");
}

async function slowScrollThroughSkills() {
    console.log('📜 Starting slow scroll through skills...');

    const scrollHeight = document.body.scrollHeight;
    const viewportHeight = window.innerHeight;
    const scrollCount = Math.floor(Math.random() * 3) + 4;

    for (let i = 0; i < scrollCount; i++) {
        const scrollPercent = Math.random() * 0.2 + 0.1;
        const currentScroll = window.pageYOffset;
        const maxScroll = scrollHeight - viewportHeight;

        const scrollTo = Math.min(currentScroll + (scrollPercent * viewportHeight), maxScroll);

        window.scrollTo({
            top: scrollTo,
            behavior: 'smooth'
        });

        const pauseTime = Math.random() * 1200 + 1000;
        await new Promise(resolve => setTimeout(resolve, pauseTime));
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
    await new Promise(resolve => setTimeout(resolve, 1000));
}

async function navigateBackToProfile() {
    console.log('🔙 Starting navigateBackToProfile...');
    try {
        const backButtonSelectors = [
            'button[aria-label="Back to the main profile page"]',
            'button.artdeco-button--circle[aria-label*="Back"]',
            '.display-flex.justify-flex-start.align-items-center button.artdeco-button--circle'
        ];

        let backButton = null;

        for (const selector of backButtonSelectors) {
            backButton = document.querySelector(selector);
            if (backButton) {
                console.log(`✅ Found back button using selector: ${selector}`);
                break;
            }
        }

        if (!backButton) {
            const svgUse = document.querySelector('svg use[href="#arrow-left-medium"]');
            if (svgUse) {
                backButton = svgUse.closest('button');
                if (backButton) {
                    console.log('✅ Found back button using SVG icon');
                }
            }
        }

        if (!backButton) {
            console.log("⚠️ Back button not found, using browser history...");
            window.history.back();
            await new Promise(resolve => setTimeout(resolve, 2500));
            console.log('✅ Browser history.back() executed');
            return;
        }

        console.log("✅ Clicking back button...");
        backButton.click();

        console.log('⏳ Waiting for navigation to complete...');
        await new Promise(resolve => setTimeout(resolve, 2500));

        const maxRetries = 5;
        let retries = 0;

        while (retries < maxRetries) {
            const profileElements = [
                document.querySelector("h1.text-heading-xlarge"),
                document.querySelector(".pv-text-details__left-panel"),
                document.querySelector("div#experience")
            ];

            const foundElements = profileElements.filter(el => el !== null);

            if (foundElements.length >= 2) {
                console.log(`✅ Successfully navigated back to profile page (${foundElements.length}/3 elements found)`);
                break;
            }

            console.log(`⏳ Waiting for profile page to load... retry ${retries + 1}/${maxRetries}`);
            await new Promise(resolve => setTimeout(resolve, 600));
            retries++;
        }

        await new Promise(resolve => setTimeout(resolve, 1200));
        console.log('✅ Navigation complete with buffer');

    } catch (error) {
        console.error("❌ Error in navigateBackToProfile:", error);
        throw error;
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
            console.log("❌ Interests section not found on page");
            return "";
        }
        console.log('✅ Found interests section');

        interestsSection.scrollIntoView({ behavior: 'smooth', block: 'center' });
        await new Promise(resolve => setTimeout(resolve, 2000));

        const allShowAllLinks = Array.from(document.querySelectorAll('a.optional-action-target-wrapper'));

        console.log(`📊 Found ${allShowAllLinks.length} optional-action-target-wrapper links`);

        const interestsButtons = allShowAllLinks.filter(link => {
            const text = link.textContent.trim().toLowerCase();
            return text.includes('show all') && (
                text.includes('top voices') ||
                text.includes('companies') ||
                text.includes('groups') ||
                text.includes('newsletters') ||
                text.includes('schools')
            );
        });

        console.log(`📊 Found ${interestsButtons.length} interests-related Show all buttons`);

        if (interestsButtons.length === 0) {
            console.log("❌ No interests 'Show all' buttons found - profile may not have interests");
            return "";
        }

        const firstButton = interestsButtons[0];
        console.log(`✅ Clicking: "${firstButton.textContent.trim()}"`);

        await new Promise(resolve => setTimeout(resolve, Math.random() * 800 + 600));
        firstButton.click();

        await new Promise(resolve => setTimeout(resolve, 3000));

        function extractTabData(tabPanel, category) {
            if (!tabPanel) {
                console.warn(`⚠️ Tab panel for ${category} not found.`);
                return;
            }

            const items = tabPanel.querySelectorAll('.artdeco-list__item');
            if (items.length === 0) {
                console.warn(`⚠️ No items found in ${category} tab.`);
                return;
            }

            console.log(`📊 Found ${items.length} items in ${category} tab`);

            const data = [];
            items.forEach((item, index) => {
                const link = item.querySelector('a.optional-action-target-wrapper');
                const nameElement = item.querySelector('.t-bold span[aria-hidden="true"]');
                const followerCountElement = item.querySelector('.pvs-entity__caption-wrapper');

                if (!nameElement) {
                    console.warn(`⚠️ Interest item ${index + 1} in ${category}: Name element not found.`);
                    return;
                }

                const name = nameElement.textContent.trim();
                const followerCount = followerCountElement ? followerCountElement.textContent.trim() : '';

                data.push(followerCount ? `${name} (${followerCount})` : name);

                if (index < 2) {
                    console.log(`  📌 ${category} ${index + 1}: ${name} ${followerCount ? '(' + followerCount + ')' : ''}`);
                }
            });

            interestsData[category] = data;
            console.log(`✅ Extracted ${data.length} ${category}`);
        }

        await slowScrollThroughModal();

        const tabPanels = document.querySelectorAll('.artdeco-tabpanel');
        console.log(`📊 Found ${tabPanels.length} tab panels`);

        tabPanels.forEach((panel, index) => {
            const ariaLabelledBy = panel.getAttribute('aria-labelledby');

            const tabButton = document.getElementById(ariaLabelledBy);
            if (tabButton) {
                const tabText = tabButton.textContent.trim().toLowerCase();
                console.log(`📑 Panel ${index + 1}: "${tabText}"`);

                if (tabText.includes('voice')) {
                    console.log('  ⏭️ Skipping Top Voices');
                } else if (tabText.includes('compan')) {
                    extractTabData(panel, 'companies');
                } else if (tabText.includes('group')) {
                    extractTabData(panel, 'groups');
                } else if (tabText.includes('newsletter')) {
                    extractTabData(panel, 'newsletters');
                } else if (tabText.includes('school')) {
                    extractTabData(panel, 'schools');
                }
            } else {
                console.log(`⚠️ Panel ${index + 1}: Tab button not found for aria-labelledby="${ariaLabelledBy}"`);
            }
        });

        console.log('📋 Extracted interests summary:', {
            companies: interestsData.companies.length,
            groups: interestsData.groups.length,
            newsletters: interestsData.newsletters.length,
            schools: interestsData.schools.length
        });

        console.log('⏳ Waiting 4-6 seconds before closing modal...');
        await new Promise(resolve => setTimeout(resolve, Math.random() * 2000 + 4000));

        const closeBtn = document.querySelector('button[data-test-modal-close-btn], button[aria-label*="Dismiss"]');
        if (closeBtn) {
            closeBtn.click();
            console.log('✅ Closed interests modal using close button');
        } else {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27 }));
            console.log('✅ Closed interests modal using ESC key');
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

    const result = formatted.join(" | ");
    console.log(`📋 Final interests result: ${result ? result.substring(0, 100) + '...' : 'No interests found'}`);
    return result;
}

async function slowScrollThroughModal() {
    console.log('📜 Slow scrolling through modal...');

    const modal = document.querySelector('.artdeco-modal__content, [role="dialog"]');
    if (!modal) return;

    const scrollHeight = modal.scrollHeight;
    const viewportHeight = modal.clientHeight;
    const scrollCount = Math.floor(Math.random() * 3) + 3;

    for (let i = 0; i < scrollCount; i++) {
        const scrollPercent = Math.random() * 0.2 + 0.15;
        const currentScroll = modal.scrollTop;
        const maxScroll = scrollHeight - viewportHeight;

        const scrollTo = Math.min(currentScroll + (scrollPercent * viewportHeight), maxScroll);

        modal.scrollTo({
            top: scrollTo,
            behavior: 'smooth'
        });

        await new Promise(resolve => setTimeout(resolve, Math.random() * 1200 + 1000));
    }

    modal.scrollTo({ top: 0, behavior: 'smooth' });
    await new Promise(resolve => setTimeout(resolve, 1000));
}

async function extractLinkedInProfile() {
    console.log('🎯 ============ STARTING PROFILE EXTRACTION ============');

    const profileUrl = formatProfileUrl(window.location.href);
    console.log(`📌 Captured profile URL at start: ${profileUrl}`);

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
        "Profile Url": profileUrl,
    };

    try {
        console.log('📝 Extracting Name...');
        await dataExtractionPause('name');
        const nameSelectors = ["h1", "div.text-heading-xlarge", "h1.text-heading-xlarge"];
        for (const selector of nameSelectors) {
            try {
                const nameElem = document.querySelector(selector);
                const name = safeText(nameElem);
                if (name && name.length > 1) {
                    data["Name"] = name;
                    console.log(`✅ Name extracted: ${name}`);
                    break;
                }
            } catch (e) {
                continue;
            }
        }
        if (!data["Name"]) console.log('⚠️ Name not found');

        console.log('📝 Extracting Designation...');
        await dataExtractionPause('title');
        const headlineSelectors = [
            "div.text-body-medium.break-words",
            "div.ph5 div.text-body-medium",
            ".pv-text-details__left-panel .text-body-medium"
        ];
        for (const selector of headlineSelectors) {
            try {
                const headlineElem = document.querySelector(selector);
                const designation = safeText(headlineElem);
                if (designation && designation.length > 1) {
                    data["Designation"] = designation;
                    console.log(`✅ Designation extracted: ${designation}`);
                    break;
                }
            } catch (e) {
                continue;
            }
        }
        if (!data["Designation"]) console.log('⚠️ Designation not found');

        console.log('📝 Extracting Location...');
        await dataExtractionPause('location');
        const locationSelectors = [
            "span.text-body-small.inline.t-black--light.break-words",
            ".pv-text-details__left-panel .pb2 .text-body-small",
            "div.ph5 span.text-body-small"
        ];
        for (const selector of locationSelectors) {
            try {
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
                    console.log(`✅ Location extracted: ${location}`);
                    break;
                }
            } catch (e) {
                continue;
            }
        }
        if (!data["Location"]) console.log('⚠️ Location not found');

        const followersConnections = await extractFollowersAndConnections();
        data["Followers"] = followersConnections.followers;
        data["Connections"] = followersConnections.connections;

        console.log('📝 Extracting Experience...');
        await new Promise(resolve => setTimeout(resolve, randomViewDuration('experience')));
        const experienceData = await extractExperience();
        if (experienceData["Experience"]) {
            data["Experience"] = experienceData["Experience"];
            console.log(`✅ Experience extracted: ${experienceData["Experience"].substring(0, 50)}...`);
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
            console.log(`✅ Education extracted: ${data["Education"].substring(0, 50)}...`);
        } else {
            console.log('⚠️ Education not found');
        }

        await new Promise(resolve => setTimeout(resolve, randomViewDuration('default')));
        data["Skills"] = await extractSkills();

        await new Promise(resolve => setTimeout(resolve, randomViewDuration('default')));
        data["Interests"] = await extractInterests();

        console.log('📝 Extracting About section...');
        await new Promise(resolve => setTimeout(resolve, randomViewDuration('about')));
        data["About"] = await extractAboutSection();
        if (data["About"]) {
            console.log(`✅ About extracted: ${data["About"].substring(0, 50)}...`);
        } else {
            console.log('⚠️ About section not found');
        }

        console.log(`✅ Final Profile URL: ${data["Profile Url"]}`);

    } catch (error) {
        console.error('❌ Critical error in extractLinkedInProfile:', error);
    }
    console.log('📤 ABOUT TO SEND PROFILE to background');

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
            console.log(`✅ DOM settled - found ${loadedElements.length} critical elements`);
            break;
        }

        console.log(`⏳ DOM still loading... retry ${retries + 1}/${maxRetries}`);
        await new Promise(resolve => setTimeout(resolve, 500));
        retries++;
    }

    const finalBuffer = Math.random() * 800 + 600;
    await new Promise(resolve => setTimeout(resolve, finalBuffer));
}

async function handleScrapeProfile(sendResponse) {
    // ✅ Respond IMMEDIATELY to keep message channel alive
    sendResponse({ status: "scraping_started" });
    console.log("✅ Acknowledged scrape command, beginning work...");
    
    try {
        await waitForDOMToSettle();

        const initialDelay = 1000 + (Math.random() * 1000);
        console.log(`🎯 Starting profile interaction after ${Math.round(initialDelay / 1000)}s additional delay`);
        await new Promise(resolve => setTimeout(resolve, initialDelay));

        console.log(`📜 Beginning human-like scrolling...`);
        await humanScrolling();

        console.log(`🖱️ Starting human-like text interactions...`);
        await simulateHumanClicks();

        console.log(`⏸️ Taking human-like reading break...`);
        await humanDelay();

        if (Math.random() < 0.4) {
            console.log(`👆 Interacting with page sections...`);
            const sections = document.querySelectorAll('section[data-section]');
            if (sections.length > 0) {
                const randomSection = sections[Math.floor(Math.random() * sections.length)];
                randomSection.dispatchEvent(new Event('mouseenter'));
                await new Promise(resolve => setTimeout(resolve, Math.random() * 600 + 400));
            }
        }

        console.log(`📊 Beginning data extraction...`);
        const profile = await extractLinkedInProfile();

        console.log(`⏳ Final processing delay...`);
        const finalDelay = Math.random() * 1000 + 800;
        await new Promise(resolve => setTimeout(resolve, finalDelay));

        const columnOrder = [
            "Name", "Designation", "Current Position", "Location", "City", "State", "Country",
            "Followers", "Connections", "Experience", "Education", "Skills", "Interests", "About", "Profile Url"
        ];
        const orderedProfile = {};
        for (const col of columnOrder) {
            orderedProfile[col] = profile[col] || "";
        }

        // Send profile data back to background
        chrome.runtime.sendMessage({
            action: "profileScraped",
            profile: orderedProfile,
            url: window.location.href
        }).catch(err => {
            console.error("❌ Failed to send profile data:", err);
        });

        console.log(`✅ Profile extraction completed successfully`);

    } catch (error) {
        console.error("❌ Content script error:", error);
        
        // Send error back to background
        chrome.runtime.sendMessage({
            action: "profileScraped",
            profile: {
                "Name": `ERROR: ${error.toString()}`,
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
        }).catch(err => {
            console.error("❌ Failed to send error:", err);
        });
    } finally {
        isProcessingScrape = false;
        console.log("🔓 Content script ready for next profile");
    }
}