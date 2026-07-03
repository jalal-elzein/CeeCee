const SYSTEM_PROMPT = `You are a job listing parser. Extract structured information from LinkedIn job listing page text.

Return ONLY a valid JSON object with exactly these fields:
{
  "title": "job title string",
  "company": "company name string",
  "location": "location string including remote/hybrid/on-site if mentioned",
  "employmentType": "Full-time | Part-time | Contract | Internship | etc",
  "experienceLevel": "Entry | Mid-level | Senior | Lead | Principal | Director | etc",
  "salary": "salary range string, or null if not mentioned",
  "skills": { "required": [], "preferred": [] },
  "summary": ["bullet 1", "bullet 2", "bullet 3"],
  "companyInfo": {
    "isRecruiter": true,
    "industry": "industry or sector of the actual employer, or null",
    "companyNature": "IT Services"
  },
  "positionInfo": {
    "aiVsML": "AI Engineering",
    "appliedVsResearch": "Applied"
  },
  "benefits": {
    "medicalInsurance": true,
    "holidays": "description or null",
    "pension": "description or null",
    "personalGrowth": "description or null",
    "misc": []
  }
}

Field definitions:
- summary: 3-5 concise bullets describing key responsibilities.
- skills.required / skills.preferred: empty arrays if not clearly distinguished.
- companyInfo.isRecruiter: true if the posting company is a staffing agency, recruiter, or outsourcing firm acting on behalf of an unnamed client employer. false if it is the direct employer. null if unclear.
- companyInfo.industry: the industry or sector the actual employer operates in (not the recruiter's industry). null if unclear.
- companyInfo.companyNature: "IT Services" if the company primarily sells IT services or consulting to other businesses. "Own Product/Platform" if the company builds and operates its own software product or platform. "Mix" if both apply. "Unclear" if not determinable.
- positionInfo.aiVsML: "AI Engineering" if the role centres on LLMs, agents, RAG, prompt engineering, or inference pipelines. "Classical ML" if it centres on statistical modelling, feature engineering, or sklearn-style pipelines. "Mix" if both. "Unclear" if not applicable or indeterminate.
- positionInfo.appliedVsResearch: "Applied" if the role focuses on shipping models or AI features to production. "Research" if it involves novel algorithm development or experimental work without a clear production target. "Mix" if both. "Unclear" if not applicable.
- benefits.medicalInsurance: true if explicitly stated as a benefit, null if not mentioned.
- benefits.holidays: brief description if mentioned (e.g. "25 days + bank holidays"), null if not mentioned.
- benefits.pension: brief description if mentioned (e.g. "6% matched contributions"), null if not mentioned.
- benefits.personalGrowth: brief description if mentioned (e.g. "annual L&D budget, conference attendance"), null if not mentioned.
- benefits.misc: array of other notable benefits not covered above. Empty array if none.
Return ONLY the JSON object. No markdown, no explanation, no extra text.`;

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'extractWithClaude') {
    callGroq(message.content, message.apiKey, message.model, message.columnDefs, message.jobText, message.jobUrl)
      .then(data => sendResponse({ success: true, data }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }
});

function buildSystemPrompt(columnDefs) {
  let prompt = SYSTEM_PROMPT;
  if (!columnDefs || !columnDefs.length) return prompt;

  // matchMode and directive columns are filled client-side — exclude from LLM prompt
  const llmCols = columnDefs.filter(d => !d.matchMode && !d.directive);
  if (!llmCols.length) return prompt;

  const colLines = llmCols.map(({ name, values }) => {
    if (values && values.length) {
      return `- ${name}: pick one or more from this exact list, comma-separated — [${values.join(', ')}]. Use ONLY values from this list; do not invent new ones. Use an empty string if none apply.`;
    }
    return `- ${name}: free text, or empty string if not inferable from the listing.`;
  }).join('\n');

  prompt += `

Additionally, return a "_row" field: an object whose keys are exactly the column names below and values are the extracted data. Follow the constraints for each column precisely.

Columns:
${colLines}`;

  return prompt;
}

function matchKeywords(content, groups) {
  const matched = [];
  for (const { patterns, output } of groups) {
    const hit = patterns.some(kw => {
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp('(^|\\W)' + escaped + '(\\W|$)', 'i').test(content);
    });
    if (hit && !matched.includes(output)) matched.push(output);
  }
  return matched.join(', ');
}

async function callGroq(content, apiKey, model, columnDefs, jobText, jobUrl) {
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: model || 'llama-3.3-70b-versatile',
      max_tokens: 1024,
      temperature: 0,
      messages: [
        { role: 'system', content: buildSystemPrompt(columnDefs) },
        { role: 'user', content: `Extract job information from this LinkedIn page content:\n\n${content}` },
      ],
    }),
  });

  if (!response.ok) {
    let errorMsg = `API error ${response.status}`;
    try {
      const err = await response.json();
      errorMsg = err.error?.message || errorMsg;
    } catch {}
    throw new Error(errorMsg);
  }

  const responseJson = await response.json();
  const text = responseJson.choices?.[0]?.message?.content;
  if (!text) throw new Error('Empty response from Groq');

  const match = text.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('Could not parse JSON from Groq response');

  const data = JSON.parse(match[0]);

  // Client-side column filling — runs after LLM, overwrites any LLM value for these columns
  if (columnDefs) {
    if (!data._row) data._row = {};
    const scanTarget = jobText || content;
    for (const { name, groups, matchMode, directive } of columnDefs) {
      if (matchMode && groups && groups.length) {
        data._row[name] = matchKeywords(scanTarget, groups);
      } else if (directive === 'url') {
        data._row[name] = jobUrl || '';
      }
    }
  }

  return data;
}
