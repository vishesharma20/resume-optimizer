# Resume optimizer

Compares your resume against a job description, scores your ATS match, flags missing
skills, and rewrites weak lines.

## Live Link - https://resume-optimizer-fqku.onrender.com/

## How it works

**1. Paste your resume and the job description.**

![Landing page](screenshots/landing-page.png)

**2. Claude extracts what the job actually wants, and flags what's missing from your resume.**
Nothing gets added automatically,  each missing skill is a suggestion, not a claim.

![Suggested skills](screenshots/suggested-skills.png)

**3. You click to confirm which flagged skills are genuinely true for you.**
Only self-confirmed skills make it into the rewritten resume the tool won't invent
qualifications on your behalf.

![Selected skills](screenshots/selected-skils.png)

**4. Weak or generic lines get rewritten to match the job description's language.**

![Rewrite suggestions](screenshots/rewrite-suggestions.png)

**5. Download a fully rewritten resume, same section order as your original, tailored line
by line to the job description, plus anything you confirmed in step 3.**

![Optimized resume](screenshots/optimized-resume.png)

**6. Before vs. after comparison**, showing how re-running the analysis on the optimized
resume raises the ATS score against the same job description.

![Comparison](screenshots/optimized-resume-comparision.png)


## Files

```
resume-optimizer/
├── server.js           Backend (Express) — holds your API key, calls Groq, parses PDF/DOCX/images, generates the optimized .docx
├── package.json         Dependencies
├── .env.example          Copy to .env and add your API key
└── public/
    ├── index.html        Page structure
    ├── style.css         Styling
    └── script.js         Frontend logic (talks to server.js)
```

## Setup

1. **Install Node.js** (v18+) if you don't have it: https://nodejs.org

2. **Install dependencies**, from inside the `resume-optimizer` folder:
   ```
   npm install
   ```

3. **Add your API key.** Copy `.env.example` to `.env`:
   ```
   cp .env.example .env
   ```
   Open `.env` and paste your key:
   ```
   GROQ_API_KEY=gsk_...
   ```
   Get a key at https://console.groq.com/keys — Groq's free tier covers this comfortably for
   personal use.

4. **Run it:**
   ```
   npm start
   ```

5. Open **http://localhost:3000** in your browser.

## Using it

- Upload your resume as `.pdf`, `.docx`, `.txt`, or a **screenshot** (`.png`/`.jpg`/`.jpeg`/`.webp`)  or just paste the text directly.
- Paste the full job description.
- Click **Analyze match**.
- You'll get: an ATS score (0-100), the single highest-impact fix, missing vs matched
  skills, and rewritten versions of your weakest resume lines.
- Click **Download optimized resume (.docx)** to get a full rewritten resume, in the same
  section order and structure as your original, tailored to that job description.

## Notes on the two Groq models this uses

- `GROQ_TEXT_MODEL` (default `openai/gpt-oss-120b`)  scoring, gap analysis, and the full
  resume rewrite.
- `GROQ_VISION_MODEL` (default `qwen/qwen3.6-27b`)  reads text out of resume screenshots.
- Groq periodically retires and renames models. If either default starts returning errors,
  check https://console.groq.com/docs/models and update the matching line in `.env`  no
  code changes needed.

## Why this needs a server (not just a browser file)

Calling the Groq API directly from browser JavaScript would expose your API key to
anyone who opens dev tools on the page. `server.js` keeps the key on your machine only 
the browser talks to your local server, and your local server talks to Groq.

## Notes on accuracy

- The scoring rubric is spelled out in the prompt inside `server.js` (see `buildPrompt`) 
  weighted toward keyword/skill overlap, seniority match, quantified impact, domain
  relevance, and ATS parseability. Edit that rubric directly if you want to weight things
  differently for your field.
- Scanned/image-only PDFs won't extract text via the PDF path  save them as a screenshot
  (.png/.jpg) instead, which goes through the vision model and works fine.
- For best results, paste the complete job description (not just a summary) more of the
  JD's actual language means better keyword matching.
