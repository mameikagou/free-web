import assert from "node:assert/strict";
import test from "node:test";

process.env.OMS_NO_UPDATE_CHECK = "1";

const html = await import("../packages/core/src/html.mjs");

const INTRO = "<p>This introduction paragraph is long enough to make the article pass every content threshold easily. ".repeat(3) + "</p>";
const page = (inner, url = "https://a.test/p") => html.htmlToMarkdown(`<html><head><title>T</title></head><body>${inner}</body></html>`, url).content;
const md = (body, url) => page(`<article>${INTRO}${body}</article>`, url);

// ---------- 1 <pre> line structure ----------

test("1 <pre>: Docusaurus token-line divs and <br> become newlines", () => {
	const lines = ["my-website", "├── blog", "│   └── 2019-05-28.md", "└── package.json"];
	const docus = `<pre class="prism-code"><code>${lines
		.map((l) => `<div class="token-line" style="color:#393A34"><span class="token plain">${l}</span><br/></div>`)
		.join("")}</code></pre>`;
	assert.match(md(docus), new RegExp(`\`\`\`\n${lines.join("\n")}\n\`\`\``));
	assert.match(md(`<pre>a<br>b<br class="x">c</pre>`), /```\na\nb\nc\n```/);
	assert.match(md(`<pre><div>one</div><div>two</div></pre>`), /```\none\ntwo\n```/);
});

test("1 <pre>: real newlines (Prism/highlight.js) do not gain blank lines", () => {
	const prism = `<pre><code class="language-js"><span class="token keyword">const</span> a = 1;\n<span class="token keyword">const</span> b = 2;\n\n  return a;\n</code></pre>`;
	assert.match(md(prism), /```\nconst a = 1;\nconst b = 2;\n\n {2}return a;\n```/);
	const divLines = `<pre><div class="line">x = 1</div>\n<div class="line">y = 2</div>\n</pre>`;
	assert.match(md(divLines), /```\nx = 1\ny = 2\n```/);
	const brNewline = `<pre>p<br />\nq<br/></pre>`;
	assert.match(md(brNewline), /```\np\nq\n```/);
});

// ---------- 2 hidden ----------

test("2 hidden: attribute values and Tailwind classes are not the boolean hidden attribute", () => {
	const out = md(`<section title="The hidden cost of abstractions"><p>Section about hidden costs stays here.</p></section>
		<div class="text-base hidden md:block"><p>Desktop-only paragraph stays.</p></div>
		<div data-x='a hidden b'><p>Single-quoted value stays.</p></div>
		<div hidden><p>Real hidden promo.</p></div><div class=x hidden=""><p>Hidden with value.</p></div>`);
	assert.match(out, /Section about hidden costs stays here/);
	assert.match(out, /Desktop-only paragraph stays/);
	assert.match(out, /Single-quoted value stays/);
	assert.doesNotMatch(out, /Real hidden promo|Hidden with value/);
});

// ---------- 3 form ----------

test("3 form: ASP.NET / vBulletin forms are unwrapped, controls dropped, small widget forms removed", () => {
	const aspnet = `<form method="post" action="./Default.aspx" id="form1"><input type="hidden" name="__VIEWSTATE" value="abc" />
		<div class="content"><h1>WebForms page</h1>${"<p>Real article text inside the ASP.NET form wrapper. </p>".repeat(8)}
		<select name="s"><option>Option text</option></select><button type="submit">Submit button</button>
		<input type="text" name="q"></div></form>`;
	const out = page(aspnet);
	assert.match(out, /# WebForms page/);
	assert.match(out, /Real article text inside the ASP\.NET form wrapper/);
	assert.doesNotMatch(out, /Option text|Submit button/);

	const vb = md(`<form action="inlinemod.php" method="post"><div class="post"><p>${"vBulletin post body text. ".repeat(20)}</p></div><input type="hidden" name="do" value="x"></form>
		<form class="search"><label>Search the site</label><input type="search" name="q"><button>Go</button></form>`);
	assert.match(vb, /vBulletin post body text/);
	assert.doesNotMatch(vb, /Search the site|\bGo\b/);
	// <form-field> is a custom element, not a form.
	assert.match(md(`<form-field><p>Custom element content stays.</p></form-field>`), /Custom element content stays/);
});

// ---------- 4 sibling articles ----------

test("4 several sibling <article> posts without <main> are all kept, in order", () => {
	const post = (i) => `<article class="message" data-author="user${i}"><div class="message-body"><p>Post ${i}: ${"thread reply text with enough words to count as content. ".repeat(5)}</p></div></article>`;
	const out = page(`<div class="p-body"><h1>Thread title</h1><div class="block-body">${[1, 2, 3, 4].map(post).join("\n")}</div></div>`);
	for (const i of [1, 2, 3, 4]) assert.match(out, new RegExp(`Post ${i}: thread reply`));
	assert.ok(out.indexOf("Post 1:") < out.indexOf("Post 4:"));
	// li-wrapped posts with omitted </li> are siblings too
	const li = page(`<ol class="posts">${[1, 2].map((i) => `<li>${post(i)}`).join("")}</ol>`);
	assert.match(li, /Post 1:/);
	assert.match(li, /Post 2:/);
});

test("4 single article and article cards elsewhere keep the main article only", () => {
	const main = `<article><h1>Main story</h1>${"<p>Main story paragraph text that is clearly the content. </p>".repeat(10)}</article>`;
	const teaser = (i) => `<article class="teaser"><p>Teaser ${i}: ${"related story summary text. ".repeat(10)}</p></article>`;
	const out = page(`<div class="wrap"><div class="story">${main}</div><aside class="related-stories"><div class="list">${teaser(1)}${teaser(2)}</div></aside></div>`);
	assert.match(out, /Main story paragraph/);
	assert.doesNotMatch(out, /Teaser 1/);
	// When a <main> contains the articles, <main> wins as before (no duplicate join).
	const inMain = page(`<main><h1>Hub</h1>${teaser(1)}${teaser(2)}</main>`);
	assert.equal(inMain.match(/Teaser 1:/g).length, 1);
	assert.match(inMain, /# Hub/);
});

// ---------- 5 unclosed <li> ----------

test("5 unclosed <li> items end at the next <li> / end of list", () => {
	const out = md(`<ul><li>alpha<li>beta<li>gamma</ul><h2>After list</h2><p>Paragraph after the list.</p>`);
	assert.match(out, /- alpha\n- beta\n- gamma/);
	assert.match(out, /## After list/);
	assert.match(out, /Paragraph after the list/);
	assert.doesNotMatch(out, /- gamma After/);
	const nested = md(`<ul><li>outer<ul><li>inner one</li><li>inner two</li></ul></li><li>last</li></ul>`);
	assert.match(nested, /- outer\n- inner one\n- inner two\n+- last/);
});

// ---------- 6 attribute values with apostrophes / data-href ----------

test("6 attribute extraction pairs quotes: apostrophes in og:title and href, data-href ignored", () => {
	const doc = `<html><head><meta property="og:title" content="What's new in Node 24"><title>x</title></head><body><article>${INTRO}
		<p><a href="https://en.wikipedia.org/wiki/Conway's_Game_of_Life">Life</a> and <a data-href="/tracker" href="/real">real link</a>
		and <a href='/q?x="y"'>quoted</a> and <a href=/unquoted>bare</a>.</p></article></body></html>`;
	const { title, content } = html.htmlToMarkdown(doc, "https://a.test/p");
	assert.equal(title, "What's new in Node 24");
	assert.match(content, /\[Life\]\(https:\/\/en\.wikipedia\.org\/wiki\/Conway's_Game_of_Life\)/);
	assert.match(content, /\[real link\]\(https:\/\/a\.test\/real\)/);
	assert.match(content, /\[quoted\]\(https:\/\/a\.test\/q\?x=%22y%22\)/);
	assert.match(content, /\[bare\]\(https:\/\/a\.test\/unquoted\)/);
	const reversed = html.htmlToMarkdown(`<meta content='Rock &amp; "Roll"' property='og:title'>`, "u");
	assert.equal(reversed.title, 'Rock & "Roll"');
});

// ---------- 8 '>' inside attribute values ----------

test("8 '>' inside quoted attribute values stays inside the tag", () => {
	const out = md(`<p>Remove <a href="/del" x-on:click="items = items.filter(i => i.id !== id)">the item</a> now.</p>
		<p>Image <img alt="x>y" src="/i.png"> here and <span data-x='>'>quoted gt</span> done.</p>`);
	assert.match(out, /Remove \[the item\]\(https:\/\/a\.test\/del\) now\./);
	assert.match(out, /Image here and quoted gt done\./);
	assert.doesNotMatch(out, /x-on|src=|i\.id/);
	assert.doesNotMatch(html.stripNoiseElements(`<div x-show="a > b" class="share"><p>s</p></div><p>keep</p>`), /share|s<\/p>/);
});

// ---------- 9 block boundaries ----------

test("9 block boundaries: opening/closing blocks and <br class> break lines, inline tags don't", () => {
	const out = md(`<p>Intro here.</p>Second paragraph<div>Intro text<div>Nested block</div></div>
		<p>Line one<br class="x">Line two</p><table><tr><td>r1c1<td>r1c2<tr><td>r2c1</table>
		<p>Inline <span>span</span><em>em</em> <b>bold</b> <small>small</small> stays together.</p>`);
	assert.match(out, /Intro here\.\n\nSecond paragraph/);
	assert.match(out, /Intro text\n\nNested block/);
	assert.match(out, /Line one\nLine two/);
	assert.match(out, /r1c1 \| r1c2\n+ ?\| r2c1/);
	assert.match(out, /Inline spanem bold small stays together\./);
	assert.doesNotMatch(out, /\n{3}/);
});

// ---------- 10 bare '<' and custom elements ----------

test("10 a bare '<' is text, not a tag; custom elements are not their prefix tags", () => {
	const out = md(`<p>Use x < 10 and y > 5 in the loop.</p><p>Keep 3 <= 4 and the rest of this sentence.</p><p>Arrow <- and < / spaced.</p>`);
	assert.match(out, /Use x < 10 and y > 5 in the loop\./);
	assert.match(out, /Keep 3 <= 4 and the rest of this sentence\./);
	assert.match(out, /Arrow <- and < \/ spaced\./);
	const custom = md(`<p>Before <svg-icon name="x"></svg-icon> icon.</p><p>Middle text survives.</p><svg><path d="M0"/></svg><p>End text.</p>`);
	assert.match(custom, /Before icon\./);
	assert.match(custom, /Middle text survives/);
	assert.match(custom, /End text/);
});

// ---------- 11 link safety and <base> ----------

test("11 only http(s)/ftp links survive; <base href> is honoured", () => {
	const out = md(`<p><a href="java&#x09;script:alert(1)">tab js</a> <a href="vbscript:msgbox(1)">vb</a>
		<a href=" JAVASCRIPT:alert(1)">upper</a> <a href="data:text/html,x">data</a> <a href="mailto:a@b.c">mail</a>
		<a href="ftp://f.test/x">ftp</a></p>`);
	for (const label of ["tab js", "vb", "upper", "data", "mail"]) assert.match(out, new RegExp(`(^|\\s)${label}(\\s|$)`));
	assert.doesNotMatch(out, /script:|vbscript|data:text|mailto/i);
	assert.match(out, /\[ftp\]\(ftp:\/\/f\.test\/x\)/);

	const based = html.htmlToMarkdown(
		`<html><head><base href="/docs/v2/"><base href="https://wrong.test/"></head><body><article>${INTRO}<p><a href="guide.html">Guide</a> <a href="/abs">Abs</a></p></article></body></html>`,
		"https://site.test/start/page",
	).content;
	assert.match(based, /\[Guide\]\(https:\/\/site\.test\/docs\/v2\/guide\.html\)/);
	assert.match(based, /\[Abs\]\(https:\/\/site\.test\/abs\)/);
});

// ---------- 12 cleanTitle ----------

test("12 cleanTitle keeps literal HTML element names, strips highlight markup", () => {
	assert.equal(html.cleanTitle("<br>: The Line Break element - HTML | MDN"), "<br>: The Line Break element - HTML | MDN");
	assert.equal(html.cleanTitle("The &lt;div&gt; tag"), "The <div> tag");
	assert.equal(html.cleanTitle("<em>Rust</em> async"), "Rust async");
	assert.equal(html.cleanTitle('<span class="hl">Vec</span>&lt;T&gt;  in   <b>Rust</b>'), "Vec<T> in Rust");
	assert.equal(html.cleanTitle("&amp;lt;b&amp;gt;x"), "<b>x");
	assert.equal(html.cleanTitle("Tom &amp;amp; Jerry"), "Tom & Jerry");
	assert.equal(html.cleanTitle("<mark>React</mark> <div> vs <span>"), "React <div> vs");
	assert.equal(html.cleanTitle(null), "");
	// cleanSnippet's contract is unchanged.
	assert.equal(html.cleanSnippet("&amp;lt;span&amp;gt;hello&amp;lt;/span&amp;gt; world"), "hello world");
});

// ---------- 13 isBlockedOrThinContent ----------

test("13 'sign in to Xbox' is not the X login wall; 'Log in to X' still is", () => {
	const xbox = "How to sign in to Xbox Live on your console. Press the Xbox button, choose Profile & system, then Add or switch. ".repeat(3);
	assert.equal(html.isBlockedOrThinContent("Sign in to Xbox", xbox), false);
	assert.equal(html.isBlockedOrThinContent("Xero help", "Log in to Xero with your email address and password, then set up two-step authentication. ".repeat(3)), false);
	assert.equal(html.isBlockedOrThinContent("X", "Don't miss what's happening. Log in to X to see posts. ".repeat(6)), true);
	assert.equal(html.isBlockedOrThinContent("x.com", "Something went wrong. Sign in to x.com to continue reading this thread right now. ".repeat(3)), true);
});

// ---------- 14 named entities ----------

test("14 named entities decode once; unknown names and invalid numbers stay literal", () => {
	const d = html.decodeHtmlEntities;
	assert.equal(d("&rsquo;&lsquo;&ldquo;&rdquo;"), "’‘“”");
	assert.equal(d("caf&eacute; &times; &bull; &euro;5 &hellip; &mdash; &ndash; &copy; &reg; &trade; &middot;"), "café × • €5 … — – © ® ™ ·");
	assert.equal(d("&laquo;&raquo; 20&deg; &plusmn;1 &frac12; &yen;&pound;&cent; &sect;&para;"), "«» 20° ±1 ½ ¥£¢ §¶");
	assert.equal(d("co&shy;operate a&zwj;b a&zwnj;b"), "cooperate a\u200db a\u200cb");
	assert.equal(d("&aacute;&uuml;&ntilde;&ccedil;&szlig;&Eacute;&Ouml;"), "áüñçßÉÖ");
	assert.equal(d("&notanentity; &#0; &#x110000; &amp;lt;"), "&notanentity; &#0; &#x110000; &lt;");
	assert.equal(d("&#65;&#x42;&AMP;"), "AB&");
	assert.match(md(`<p>It&rsquo;s caf&eacute; &mdash; &amp;eacute; stays escaped once.</p>`), /It’s café — &eacute; stays escaped once\./);
});

// ---------- review follow-ups ----------

test("review: raw-text markers inside attribute values, anchors without href, unquoted href with '='", () => {
	const out = md(`<div title="<script>" data-c="<!--"><p>Text after the odd attributes survives.</p></div>
		<p><a name="top"></a><a id="x"><a href="/inner">inner link</a></a> and <a href=/search?q=foo&amp;n=2>search</a>.</p>`);
	assert.match(out, /Text after the odd attributes survives/);
	assert.match(out, /\[inner link\]\(https:\/\/a\.test\/inner\)/);
	assert.match(out, /\[search\]\(https:\/\/a\.test\/search\?q=foo&n=2\)/);
});

test("review: last unclosed <li> without list end, <br> keeps next-line indent, layout cells keep paragraphs", () => {
	const li = md(`<ul><li>one<li>two</div><h2>Heading after</h2><p>Para after.</p>`);
	assert.match(li, /- one/);
	assert.match(li, /## Heading after/);
	assert.doesNotMatch(li, /two\s*Heading/);
	assert.match(md(`<pre>if (x) {<br>\n    y();<br>\n}</pre>`), /```\nif \(x\) \{\n {4}y\(\);\n\}\n```/);
	const para = "Layout cell paragraph with plenty of words to exceed the data-cell limit. ".repeat(5);
	const layout = md(`<table><tr><td><p>${para}</p><p>Second layout paragraph.</p></td></tr></table>`);
	assert.match(layout, /limit\.\n\nSecond layout paragraph\./);
	assert.doesNotMatch(layout, /\|/);
});

test("review: story + related cards stays the story; posts with post-like classes are joined", () => {
	const story = `<article class="story">${"<p>Story paragraph with real content words in it. </p>".repeat(12)}</article>`;
	const card = (i) => `<article class="card"><p>Card ${i} ${"teaser text for another story. ".repeat(8)}</p></article>`;
	const out = page(`<div class="wrap">${story}${card(1)}${card(2)}</div>`);
	assert.match(out, /Story paragraph/);
	assert.doesNotMatch(out, /Card 1/);
	const long = `<article class="post">${"<p>Opening post with a long question body. </p>".repeat(12)}</article>`;
	const reply = `<article class="post reply"><p>Reply ${"short answer text that helps. ".repeat(8)}</p></article>`;
	const thread = page(`<div class="topic">${long}${reply}${reply}</div>`);
	assert.match(thread, /Opening post/);
	assert.match(thread, /Reply short answer/);
});

test("review: X-Ray is not X, placeholders can't be forged, named entities are case-sensitive", () => {
	assert.equal(html.isBlockedOrThinContent("X-Ray", "Sign in to X-Ray to manage your test plans, executions and reports in Jira. ".repeat(3)), false);
	assert.match(md(`<p>Forged &#xE000;0&#xE001; placeholder.</p><pre>code</pre>`), /Forged 0 placeholder\.\n\n```\ncode\n```/);
	assert.equal(html.decodeHtmlEntities("&Eacute;&eacute;&EACUTE;&AMP;&NBSP;x"), "Éé&EACUTE;& x");
});

// ---------- 7 ReDoS: adversarial inputs ----------

test("7 adversarial inputs (2 MB) convert in linear time", () => {
	const N = 2 * 1024 * 1024;
	const rep = (s) => s.repeat(Math.ceil(N / s.length));
	const cases = {
		"unclosed <!-- + text": `<p>before</p><!--${rep("text ")}`,
		"'<a ' repeated": rep("<a "),
		"'x < y ' repeated": rep("x < y "),
		"unclosed <a href> repeated": rep('<a href="x">'),
		"'<li>item ' repeated": rep("<li>item "),
		"aria-hidden divs": rep('<div aria-hidden="true"><i></i></div>'),
		"5000 nested divs": `${"<div>".repeat(5000)}${rep("deep text ")}${"</div>".repeat(5000)}`,
		"1 MB attribute value": `<div title="${"v".repeat(N / 2)}"><p>${rep("t ").slice(0, N / 2)}</p></div>`,
		"unclosed <pre>": `<pre>${rep("code line\n")}`,
		"'<' repeated": rep("<"),
		"'<!' repeated": rep("<!"),
		"'<a title=\"' repeated": rep('<a title="'),
		"unclosed <script> repeated": rep("<script>x"),
		"nested noise candidates": `${'<div class="share">'.repeat(3000)}${rep("x ")}${"</div>".repeat(3000)}`,
		"unclosed <h2>/<code>/<blockquote>": rep("<h2>a<code>b<blockquote>c"),
		"entities without ;": rep("&amp &#12 &x"),
		"<a name> anchors + one </a>": `${rep("<a name=x>t ")}</a>`,
		"quoted <script> in attributes": rep('<i title="<script>">x</i>'),
		"<td> cells": rep("<td>x"),
		"many sibling articles": rep(`<article class="post">${"w ".repeat(110)}</article>`),
	};
	const timings = [];
	for (const [name, input] of Object.entries(cases)) {
		const t0 = performance.now();
		const out = html.htmlToMarkdown(input, "https://a.test/");
		html.looksLikeChallengePage("", input);
		const ms = performance.now() - t0;
		timings.push(`${name}: ${ms.toFixed(0)}ms`);
		assert.equal(typeof out.content, "string");
		assert.ok(ms < 1500, `${name} took ${ms.toFixed(0)}ms`);
	}
	console.log(`adversarial timings (2 MB): ${timings.join(", ")}`);
	assert.equal(html.htmlToMarkdown(`<p>kept</p><!-- unclosed <p>dropped</p>`, "u").content, "kept");
});

test("Round 4 HTML fixes: commented <title>/<meta>/<base> ignored; unspaced hidden attr dropped; hidden=until-found kept", () => {
	const page = `<!-- <meta property="og:title" content="WRONG"><base href="https://evil.example/"> -->
		<script>var x = '<meta property="og:title" content="SCRIPT_WRONG">';</script>
		<title>Real Title</title>
		<body>
			<div class="x"hidden>UNSPACED_HIDDEN_SECRET</div>
			<div hidden="until-found">SEARCHABLE_COLLAPSED_SECTION</div>
			<p>${"Visible article prose paragraph. ".repeat(12)}<a href="/docs">Docs</a></p>
		</body>`;
	const out = html.htmlToMarkdown(page, "https://good.example/start");
	assert.equal(out.title, "Real Title");
	assert.match(out.content, /\[Docs\]\(https:\/\/good\.example\/docs\)/);
	assert.ok(!out.content.includes("UNSPACED_HIDDEN_SECRET"));
	assert.ok(out.content.includes("SEARCHABLE_COLLAPSED_SECTION"));
});
