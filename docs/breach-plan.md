# What to do after a data breach

**Draft, not legal advice.** For the person who runs the tool. Fill in the table below before a real client uses it, in a private copy: this file is public.

| Fill in | |
| --- | --- |
| Business name | |
| Who decides, and their phone number | |
| Data protection authority of your country ([list](https://www.edpb.europa.eu/about-edpb/about-edpb/members_en)) | |
| Link to its breach form | |
| Lawyer or data protection adviser, if you have one | |

A breach is any loss, change, leak or misuse of personal data. Losing access counts too, for example when files are deleted too early or the recovery code is lost.

**The deadline is 72 hours.** It starts when you are reasonably sure that personal data was affected, and weekends count. You can report first and send missing details later.

## 1. Stop it

Write down the time, then find your case. If you aren't sure, take the worse one.

| What happened | Can somebody read files? | Do this now |
| --- | --- | --- |
| A link got into the wrong hands | No. They can only send files | Close the request and send a new link. Don't trust files that arrived after the leak |
| Someone copied the stored files or the database | Not the files or their names. The references, document types, sizes and times, yes | Take both Workers offline and secure the Cloudflare account |
| Someone signed in as you | Not without the recovery code. They could see the list, and close or delete requests | End the sign-ins, secure your email account, then check the log |
| Someone may know the recovery code | Yes, if they can also sign in or have a copy of the stored data | End the sign-ins, then replace the key |
| Someone got into the Cloudflare account, or a page was changed | **Yes.** Every file sent or opened while the changed page was online, and the recovery code if you typed it | Secure the account, take both Workers offline, then replace the key |
| Your computer was stolen or infected | **Yes.** Downloaded files are ordinary files. On an infected computer, also the recovery code | Use another device. End the sign-ins, change your passwords, then replace the key |
| The recovery code was lost, or files were deleted too early | No, but the files are lost | Ask the clients to send them again. For a lost code, replace the key |
| A serious fault was found in this code or in `@hpke/core` | It depends on the fault | Take the client Worker offline until it is fixed |

**Take a Worker offline.** Cloudflare dashboard > Workers & Pages > the Worker > Settings > Domains & Routes, and remove its address. Do `file-requests` (`files.gkdevservices.com`) first, then `file-requests-owner` (`owner.gkdevservices.com`). The automatic deletion keeps running. A new deployment puts the address back online.

**End the sign-ins.** Zero Trust > Team & Resources > Users > select the user > Action > Revoke. The next visit should ask for a new code. **Revoke existing tokens** in the application is not enough: Cloudflare also keeps an account-wide session, which lets the same browser back in without a code (seen on 2026-12-25). Someone who can read your email can still sign in again, so secure your email account at the same time.

**Secure the Cloudflare account.** In My Profile: change the password, revoke every other session, check two-factor authentication, and roll or delete all API tokens. Then deploy both Workers again from a commit you trust.

**Replace the key.** Old links contain the old key, so the order matters:

1. Download what you still need, if you can. Then delete every request in the owner page.
2. Run `npx wrangler d1 execute secure-file-share --remote --config src/owner-worker/wrangler.jsonc --command "DELETE FROM owner_key"`.
3. Reload the owner page and set up a new key. Save the new recovery code.
4. Send every client a new link.

## 2. Save the evidence

Do this on the first day, because some of it disappears.

- **Sign-ins:** Zero Trust > Insights > Logs > Access authentication logs. The free plan keeps them for up to 24 hours.
- **The tool's own log:** the owner page. Entries last 90 days.
- **Changes to the account:** Manage Account > Audit Logs.
- **Published versions:** Workers & Pages > each Worker > Deployments.

Save screenshots with the time. Don't put client documents in them.

## 3. Decide who to tell

| Who | When | Not needed if |
| --- | --- | --- |
| The authority (Article 33) | Within 72 hours. If you are later, say why | A risk to people is unlikely. For example, only encrypted files leaked, the key is safe, and the clients still have the originals |
| The clients affected (Article 34) | Without undue delay, if the risk to them is high | The data was unreadable to whoever got it, or you have removed the high risk |
| The business you run the tool for, if it isn't yours | Without undue delay. That business then tells the authority and its clients | Never |

If a stranger may have read an identity card, a payslip or a bank statement, treat the risk as high. If you can't decide, ask the authority or an adviser before the 72 hours are over.

**The report to the authority contains:**

1. What happened, with the kinds of data and roughly how many people and files
2. Who can answer questions, and how to reach them
3. What could happen to the people affected
4. What you have done and will do about it

**Message to a client**, in plain words:

> On [date] we found that [what happened]. It affects these documents you sent us: [list]. This could mean [likely consequence].
>
> We have [what you did]. We advise you to [for example, watch your bank account, or ask for a new identity card].
>
> For questions, write to [address] or call [number].

Don't send the message through the tool, or from an email account that may be affected.

## 4. Write it down

Do this for every breach, also one you don't report. The authority can ask for it.

- When it happened, when you noticed it, and how
- What data, how many people, and which requests
- What it led to, and what you did
- Whether you told the authority and the clients, when, and why or why not
- What you changed so that it doesn't happen again

## Keep this plan current

Read it once a year and after every breach. Last checked on 25 December 2026: the deadline is still 72 hours. The EU is discussing a change to 96 hours, which isn't law yet.

Sources: GDPR [Article 33](https://gdpr-info.eu/art-33-gdpr/) and [Article 34](https://gdpr-info.eu/art-34-gdpr/), [EDPB Guidelines 9/2022](https://www.edpb.europa.eu/our-work-tools/our-documents/guidelines/guidelines-92022-personal-data-breach-notification-under_en), and Cloudflare's page on [securing a compromised account](https://developers.cloudflare.com/fundamentals/account/account-security/secure-a-compromised-account/).
