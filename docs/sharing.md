# Sharing files and photos between people

Nextcloud and Immich both share between their own users already, so the portal doesn't add a separate
sharing system on top. Because everyone signs in to both apps with their portal account, the person you
share with has the same name there as in the portal.

**One thing to know first:** Nextcloud and Immich create someone's account the first time they open the
app through the portal. Until the other person has opened Nextcloud (or Immich) once, it doesn't know about
them, so their name won't come up when you search for it. Ask them to open the tile once, then share.

## Nextcloud: a folder two people both use

1. In **Files**, find the folder (or make a new one) and click its **Share** icon.
2. Type the other person's name or portal username and pick them from the list.
3. Open the share's settings and choose what they can do: view only, or **edit** (add, change and delete
   files). Editing is what you want for a folder you both work in.

The folder shows up in their Files right away, and under **Shares → Shared with you**. Changes either of you
make appear for both, including through the desktop and phone apps. Files in a shared folder count against
the quota of the person who shared it, not the person it's shared with.

### A folder for a whole group: Team folders

For a folder that belongs to a group rather than to one person (a family folder, say), use Nextcloud's
**Team folders** app (it used to be called Group folders; its `occ` commands still start with `groupfolders:`).

1. As a Nextcloud admin, install **Team folders** from **Apps**.
2. In Nextcloud's **Users** page, make a group (for example `family`) and add people to it. They need to
   have opened Nextcloud once to be listed.
3. In **Administration settings → Team folders**, make a folder, give the group access, and set what the group
   can do and how much space the folder may use.

A Team folder has its own quota, so it doesn't use up anyone's personal space, and it stays put if a member
leaves.

## Immich: photos two people both see

Immich has two ways to share.

**Shared albums** are for a set of photos you both add to (a trip, the kids, the house):

1. Open **Albums**, make an album (or open one) and click **Share**.
2. Pick the other person. Give them permission to add photos, or let them view only.

Each person's photos stay in their own library and count against their own storage. The album gathers
them in one place.

**Partner sharing** shares *everything* in your library with one person (archived and deleted photos
excepted):

1. Open **Account settings → Partner sharing** and add the other person.
2. They can then turn on showing your photos in their timeline.

Partner sharing goes one way. If you both want to see each other's photos, you each add the other.

## What the portal might add later

Managing groups once in the portal, so they appear in Nextcloud (for Team folders) and in the portal's own
app visibility, would mean sending a `groups` claim at sign-in and turning on Nextcloud's group provisioning.
That isn't built yet. For now, make groups in Nextcloud itself.
