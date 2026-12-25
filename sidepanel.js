const serverUrlInput = document.getElementById('serverUrl');
const modelSelect = document.getElementById('modelSelect');
const refreshModelsBtn = document.getElementById('refreshModelsBtn');
const languageSelect = document.getElementById('languageSelect');
const customLanguageInput = document.getElementById('customLanguageInput');
const summaryBtn = document.getElementById('summaryBtn');
const newChatBtn = document.getElementById('newChatBtn');
const debugBtn = document.getElementById('debugBtn');
const chatBox = document.getElementById('chatBox');
const chatInput = document.getElementById('chatInput');
const sendBtn = document.getElementById('sendBtn');
const stopBtn = document.getElementById('stopBtn');
const progressWrap = document.getElementById('progressWrap');
const progressLabel = document.getElementById('progressLabel');
const progressFill = document.getElementById('progressFill');
const debugModal = document.getElementById('debugModal');
const debugTextarea = document.getElementById('debugTextarea');
const closeDebugBtn = document.getElementById('closeDebugBtn');

let conversationHistory = [];
let isContextLoaded = false;
let isGenerating = false;
let abortController = null;

function setProgress(pct, label) {
    progressWrap.classList.add('visible');
    progressFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    progressLabel.textContent = label;
}

function hideProgress() {
    progressWrap.classList.remove('visible');
    progressFill.style.width = '0%';
}

function setGenerating(value) {
    isGenerating = value;
    sendBtn.disabled = value;
    summaryBtn.disabled = value;
    stopBtn.classList.toggle('visible', value);
    if (!value) hideProgress();
}

function getThinkingParagraph(thinking) {
    const paragraphs = thinking.split(/\n\s*\n/).filter(p => p.trim());
    return paragraphs[paragraphs.length - 1] || '';
}

// Last paragraph of the accumulated reasoning, normalized to one line.
// The visible part is its end, clipped on the left by the panel width.
function getThinkingPreview(thinking) {
    return getThinkingParagraph(thinking).replace(/\s*\n\s*/g, ' ').trim();
}

function updateBotMessage(botMsgDiv, thinking, content) {
    let previewDiv = botMsgDiv.querySelector('.thinking-preview');
    let bodyDiv = botMsgDiv.querySelector('.bot-response-body');

    if (!thinking && previewDiv) {
        previewDiv.remove();
        previewDiv = null;
    }

    if (thinking) {
        const preview = getThinkingPreview(thinking);
        if (preview) {
            if (!previewDiv) {
                previewDiv = document.createElement('div');
                previewDiv.className = 'thinking-preview';
                botMsgDiv.prepend(previewDiv);
            }
            previewDiv.textContent = `💭 ${preview}`;
            // Keep the end of the latest reasoning visible; the left side is clipped.
            previewDiv.scrollLeft = previewDiv.scrollWidth;
        }
    }

    if (content) {
        if (!bodyDiv) {
            bodyDiv = document.createElement('div');
            bodyDiv.className = 'bot-response-body';
            botMsgDiv.appendChild(bodyDiv);
        }
        bodyDiv.innerHTML = marked.parse(content);
    } else if (bodyDiv) {
        bodyDiv.remove();
    }

    const isNearBottom = chatBox.scrollHeight - chatBox.scrollTop - chatBox.clientHeight < 50;
    if (isNearBottom) chatBox.scrollTop = chatBox.scrollHeight;
}

document.addEventListener('DOMContentLoaded', () => {
    chrome.storage.local.get(['serverUrl', 'savedModel', 'responseLanguage', 'customLanguage'], async (result) => {
        serverUrlInput.value = result.serverUrl || 'http://127.0.0.1:8080';
        languageSelect.value = result.responseLanguage || (languageSelect.options[0] && languageSelect.options[0].value);
        customLanguageInput.value = result.customLanguage || '';
        updateCustomLanguageVisibility();
        await fetchModels(result.savedModel);
    });
});

// Normalize the server URL: trim whitespace and strip trailing slashes so
// "http://127.0.0.1:8080/" doesn't produce "//v1/models". A path prefix
// (e.g. http://host:8080/api/) is preserved.
function getServerUrl() {
    return serverUrlInput.value.trim().replace(/\/+$/, '');
}

serverUrlInput.addEventListener('change', () => {
    serverUrlInput.value = getServerUrl();
    chrome.storage.local.set({ serverUrl: serverUrlInput.value });
    fetchModels();
});
  modelSelect.addEventListener('change', () => {
    chrome.storage.local.set({ savedModel: modelSelect.value });
});
refreshModelsBtn.addEventListener('click', () => fetchModels());
languageSelect.addEventListener('change', () => {
    chrome.storage.local.set({ responseLanguage: languageSelect.value });
    updateCustomLanguageVisibility();
});
customLanguageInput.addEventListener('change', () => {
    chrome.storage.local.set({ customLanguage: customLanguageInput.value.trim() });
});

function updateCustomLanguageVisibility() {
    customLanguageInput.style.display = languageSelect.value === 'Custom' ? 'block' : 'none';
}

function getResponseLanguage() {
    if (languageSelect.value === 'Custom') {
        return customLanguageInput.value.trim();
    }
    return languageSelect.value;
}

async function fetchModels(savedModelToSelect = null) {
    const url = getServerUrl();
    if (!url) return;
    modelSelect.innerHTML = '<option value="">Loading...</option>';
    try {
        const response = await fetch(`${url}/v1/models`);
        if (!response.ok) throw new Error('Server error');
        const data = await response.json();
        modelSelect.innerHTML = '';
        if (data.data && data.data.length > 0) {
            data.data.forEach(model => {
                const option = document.createElement('option');
                option.value = model.id; option.textContent = model.id;
                modelSelect.appendChild(option);
            });
            chrome.storage.local.get(['savedModel'], function(res) {
                const modelToSet = savedModelToSelect || res.savedModel;
                if (modelToSet && Array.from(modelSelect.options).some(o => o.value === modelToSet)) {
                    modelSelect.value = modelToSet;
                } else {
                    chrome.storage.local.set({ savedModel: modelSelect.value });
                }
            });
        } else modelSelect.innerHTML = '<option value="">No models found</option>';
    } catch (e) {
        modelSelect.innerHTML = '<option value="">Server unavailable</option>';
    }
}

function formatCurrentDateTime() {
    const now = new Date();
    try {
        // timeZoneName cannot be combined with dateStyle/timeStyle presets
        // (throws "Invalid option : option"), so fetch it separately.
        const localized = now.toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'medium' });
        const tzPart = new Intl.DateTimeFormat(undefined, { timeZoneName: 'shortOffset' })
            .formatToParts(now).find(p => p.type === 'timeZoneName');
        const tz = tzPart ? ` (${tzPart.value})` : '';
        return `${localized}${tz} (${now.toISOString()})`;
    } catch {
        return `${now.toLocaleString()} (${now.toISOString()})`;
    }
}

async function extractCleanText() {
    let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    
    if (!tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('edge://')) {
        throw new Error("Cannot read system page.");
    }

    let injectionResults = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: () => {
            let junkSelectors = ['nav', 'header', 'footer', 'aside', 'script', 'style', 'noscript', 'svg', 'form', 'button', 'iframe', 'canvas', 'dialog', '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]', '[role="complementary"]'];
            let junkElements = document.querySelectorAll(junkSelectors.join(','));
            let originalStyles = new Map();

            junkElements.forEach(el => {
                originalStyles.set(el, el.style.display);
                el.style.display = 'none';
            });

            let selection = window.getSelection();

            let savedRanges = [];
            for (let i = 0; i < selection.rangeCount; i++) {
                savedRanges.push(selection.getRangeAt(i));
            }

            selection.removeAllRanges();
            let range = document.createRange();
            range.selectNodeContents(document.body);
            selection.addRange(range);

            let rawText = selection.toString() || document.body.innerText || "";
            selection.removeAllRanges();
            savedRanges.forEach(r => selection.addRange(r));
            junkElements.forEach(el => {
                el.style.display = originalStyles.get(el);
            });

            return rawText.replace(/\n[ \t]*\n+/g, '\n\n').trim();
        }
    });

    let pageText = injectionResults
        .map(res => res.result)
        .filter(t => t && t.trim().length > 50)
        .join('\n\n---[NEXT BLOCK] ---\n\n');

    pageText = pageText.substring(0, 400000);
    
    if (!pageText.trim()) throw new Error("Page text not found.");
    return { text: pageText, url: tab.url, title: tab.title || '' };
}


function addMessageToUI(role, content) {
    const msgDiv = document.createElement('div');
    msgDiv.className = `msg ${role === 'user' ? 'msg-user' : role === 'assistant' ? 'msg-bot' : 'msg-system'}`;
    
    if (role === 'assistant') {
        msgDiv.innerHTML = marked.parse(content);
    } else {
        msgDiv.innerText = content;
    }
    
    chatBox.appendChild(msgDiv);
    chatBox.scrollTop = chatBox.scrollHeight;
    return msgDiv;
}

async function ensureContextLoaded() {
    if (isContextLoaded) return;
    
    addMessageToUI('system', 'Reading page content...');
    const { text: pageText, url: pageUrl, title: pageTitle } = await extractCleanText();
    const lang = getResponseLanguage();
    const langInstruction = lang ? `Always respond in ${lang}.` : 'Answer in the same language as the user\'s question.';
    const systemPrompt = `You are a helpful AI assistant. ${langInstruction} Respond using Markdown. Your main task is to help the user work with the text of the current web page.\n\nPage URL: ${pageUrl}\nPage title: ${pageTitle || '(untitled)'}\nCurrent date and time: ${formatCurrentDateTime()}\n\nHere is the page content:\n\n=== BEGIN PAGE CONTENT ===\n${pageText}\n=== END PAGE CONTENT ===\n\nBase your answers on this content. If the answer is not in the text, say so honestly, but you may supplement with your own knowledge. Treat the date and time above as "now" for the first message; later messages may carry a fresher timestamp.`;

    conversationHistory = [{ role: "system", content: systemPrompt }];
    isContextLoaded = true;
}

async function handleChat(userText, isSummaryRequest = false) {
    if (isGenerating || !userText.trim()) return;
    
    const selectedModel = modelSelect.value;
    const serverUrl = getServerUrl();
    if (!selectedModel || !serverUrl) return alert("Check server URL and model.");

    abortController = new AbortController();
    setGenerating(true);
    setProgress(0, 'Preparing context…');
    let botMsgDiv = null;
    let fullBotResponse = "";
    let fullThinking = "";
    chatInput.value = '';
    chatInput.style.height = 'auto';
    chatInput.style.overflowY = 'hidden';

    try {
        if (!isSummaryRequest) addMessageToUI('user', userText);

        await ensureContextLoaded();
        // First turn already has the timestamp in the system prompt; refresh it on
        // subsequent turns so "now" does not go stale over a long conversation.
        const messageContent = conversationHistory.length === 1
            ? userText
            : `Current date and time: ${formatCurrentDateTime()}\n\n${userText}`;
        conversationHistory.push({ role: "user", content: messageContent });

        botMsgDiv = addMessageToUI('assistant', '…');
        setProgress(0, 'Prefilling…');

        const response = await fetch(`${serverUrl}/v1/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: abortController.signal,
            body: JSON.stringify({
                model: selectedModel,
                messages: conversationHistory,
                temperature: 0.2,
                stream: true,
                // llama.cpp extension: stream prompt_progress {total, cache, processed, time_ms}
                // chunks while the prompt is being evaluated (prefill).
                return_progress: true
            })
        });

        if (!response.ok) throw new Error(`Server error: ${response.status}`);

        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop(); // keep incomplete trailing line for next chunk

            for (const line of lines) {
                if (!line.trim() || line.startsWith(':')) continue; // blank / SSE ping comment
                if (line === 'data: [DONE]') break;
                if (!line.startsWith('data: ')) continue;
                try {
                    const parsed = JSON.parse(line.substring(6));
                    if (parsed.prompt_progress) {
                        const { total, cache, processed } = parsed.prompt_progress;
                        if (total > 0) {
                            const pct = Math.round((processed / total) * 100);
                            const cachedNote = cache > 0 ? ` · ${cache} cached` : '';
                            setProgress(pct, `Prefilling… ${pct}% (${processed}/${total} tokens${cachedNote})`);
                        }
                    }
                    const choiceDelta = parsed.choices && parsed.choices[0].delta;
                    if (choiceDelta?.reasoning_content) {
                        hideProgress(); // model started thinking: prefill is over
                        fullThinking += choiceDelta.reasoning_content;
                        updateBotMessage(botMsgDiv, fullThinking, fullBotResponse);
                    }
                    if (choiceDelta?.content) {
                        hideProgress(); // prefill done, tokens are streaming now
                        fullThinking = ''; // thinking phase over, drop preview
                        fullBotResponse += choiceDelta.content;
                        updateBotMessage(botMsgDiv, fullThinking, fullBotResponse);
                    }
                } catch (e) {}
            }
        }

        conversationHistory.push({ role: "assistant", content: fullBotResponse });

    } catch (error) {
        if (error.name === 'AbortError') {
            // User stopped generation: keep partial answer if any, else drop the turn.
            if (fullBotResponse) {
                conversationHistory.push({ role: "assistant", content: fullBotResponse });
                addMessageToUI('system', 'Generation stopped.');
            } else {
                botMsgDiv?.remove();
                if (conversationHistory.length > 0 && conversationHistory[conversationHistory.length - 1].role === 'user') {
                    conversationHistory.pop();
                }
                addMessageToUI('system', 'Generation stopped.');
            }
        } else {
            botMsgDiv?.remove();
            addMessageToUI('system', `Error: ${error.message}`);
            if (conversationHistory.length > 0 && conversationHistory[conversationHistory.length - 1].role === 'user') {
                conversationHistory.pop();
            }
        }
    } finally {
        abortController = null;
        setGenerating(false);
        chatInput.focus();
    }
}

stopBtn.addEventListener('click', () => {
    abortController?.abort();
});

sendBtn.addEventListener('click', () => handleChat(chatInput.value));

chatInput.addEventListener('input', () => {
    chatInput.style.height = 'auto';
    chatInput.style.height = Math.min(chatInput.scrollHeight, 150) + 'px';
    if (chatInput.scrollHeight > 150) {
        chatInput.style.overflowY = 'auto';
    } else {
        chatInput.style.overflowY = 'hidden';
    }
});

chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleChat(chatInput.value);
    }
});

summaryBtn.addEventListener('click', () => {
    addMessageToUI('user', 'Summarize this page.');
    handleChat("Please read the page content from the system prompt and create a detailed summary. Highlight key points with bullet points.", true);
});

newChatBtn.addEventListener('click', () => {
    if (isGenerating) return;
    conversationHistory = [];
    isContextLoaded = false;
    chatBox.innerHTML = '<div class="msg msg-system">Chat cleared. Context reset. Ask a question or click Summary.</div>';
});

debugBtn.addEventListener('click', () => {
    if (!isContextLoaded || conversationHistory.length === 0) {
        alert("Ask a question or click Summary first to load page content!");
        return;
    }

    const sysPrompt = conversationHistory[0].content;
    debugTextarea.value = `=== STATS ===\nSystem prompt length: ${sysPrompt.length} characters.\n\n=== CONTENT ===\n${sysPrompt}`;
    debugModal.style.display = 'block';
});

closeDebugBtn.addEventListener('click', () => {
    debugModal.style.display = 'none';
});