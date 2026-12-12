// ============================================================
// Driving for Dollars — app configuration (edit me)
// Secrets (API keys) do NOT go here. They go in the server's
// environment (.env), see README.md. This file is public.
// ============================================================
window.D4D_CONFIG = {
  // Who the letters come from
  sender: {
    name: "Rob Chevez",
    company: "The CAZA Group",
    addressLine1: "11600 Sunrise Valley Dr, Suite 470",
    cityStateZip: "Reston, VA 20191",
    phone: "(703) 587-0995",
    email: "rob@thecazagroup.com",
    website: "www.thecazagroup.com",
    // Footer line on the designed letter. Phone can be swapped to "703-587-0995" on Rob's say-so.
    footerAddress: "11600 Sunrise Valley Dr, Suite 470, Reston, VA 20191"
  },
  // Default area to center the map on (Reston, VA)
  mapCenter: [38.9586, -77.3570],
  mapZoom: 12,
  // Distress tags shown as big buttons
  distressTags: [
    { id: "overgrown", label: "Overgrown yard", emoji: "🌿" },
    { id: "boarded",   label: "Boarded windows", emoji: "🪵" },
    { id: "roof",      label: "Roof damage / tarp", emoji: "🏚️" },
    { id: "trash",     label: "Trash / debris", emoji: "🗑️" },
    { id: "vacant",    label: "Looks vacant", emoji: "🚪" },
    { id: "paint",     label: "Peeling paint / siding", emoji: "🎨" },
    { id: "mail",      label: "Mail piling up", emoji: "📬" },
    { id: "notice",    label: "Code / city notice", emoji: "📄" }
  ],
  // Mail campaign: days after start for each letter
  campaign: { name: "3 letters over 6 weeks", offsetsDays: [0, 21, 42] }
};
