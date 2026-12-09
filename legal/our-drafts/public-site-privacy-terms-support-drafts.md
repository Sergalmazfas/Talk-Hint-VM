# Черновики публичных страниц /privacy, /terms, /support

Источник: `talkhint/public-site/app.js` (строки 321–335), выгружено как есть.

```js
    const pending = `<div class="support-pending"><strong>Publication pending.</strong> This page is a draft. The owner must verify the details before it can be treated as an approved policy or support channel.</div>`;
    if (path === "/privacy") {
      document.title = "Privacy publication pending — TalkHint";
      routeView.innerHTML = routePage("Privacy details are pending.", "We are not publishing an unverified privacy policy as if it were approved.", `<section class="notice-card"><h2>Owner review required</h2><p>The legal entity, data-handling disclosures, retention details and contact information have not been verified for publication.</p>${pending}<p>Do not treat this draft page as a complete privacy policy.</p></section>`);
    } else if (path === "/terms") {
      document.title = "Terms publication pending — TalkHint";
      routeView.innerHTML = routePage("Terms are pending.", "A complete, owner-approved set of terms is not available for this public draft.", `<section class="notice-card"><h2>Publication pending</h2><p>The contracting entity, service terms, limitations and applicable contact details need owner verification.</p>${pending}<p>This page is not an approved legal agreement.</p></section>`);
    } else if (path === "/support") {
      document.title = "Support details pending — TalkHint";
      routeView.innerHTML = routePage("Support details are pending.", "We do not have a verified public support address to publish here.", `<section class="notice-card"><h2>Support contact not verified</h2><p>No support email or legal entity has been approved for publication. We will not invent a contact channel.</p>${pending}<p>SMS and email delivery are not promised or implied by this page.</p></section>`);
    } else {
      document.title = "Page not found — TalkHint";
      routeView.innerHTML = routePage("This page isn’t here.", "The address may have changed. Head back to the TalkHint overview.", `<section class="notice-card"><h2>Explore TalkHint</h2><p>Learn how the phone secretary works and see the current setup limits.</p><a class="button button-primary" href="/">Go to the home page</a></section>`);
    }
  }
```
