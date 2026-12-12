# Noticer's HubSpot app (developer platform 2026.09)

HubSpot stopped creating legacy public apps on June 23, 2026, so Connect HubSpot needs an app built as a HubSpot project.
https://developers.hubspot.com/docs/apps/legacy-apps/overview

Upload from this folder with the HubSpot CLI (needs a sign-in to the HubSpot account that will own the app):

    npx @hubspot/cli account auth
    npx @hubspot/cli project upload      # answer yes when it asks to create the project

Then in HubSpot: Development > Projects > noticer-connect > the app > Auth tab. Copy Client ID and Client secret
into Vercel as HUBSPOT_CLIENT_ID and HUBSPOT_CLIENT_SECRET (never into chat or git).
https://developers.hubspot.com/docs/apps/developer-platform/build-apps/manage-apps-in-hubspot

The redirect URL here must match NEXT_PUBLIC_SITE_URL + /api/v1/connections/hubspot/callback.
Not yet validated against HubSpot's schemas (HubSpot's API host is not reachable from the build workspace).
