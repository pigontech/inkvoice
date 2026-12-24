// Plugin-framework UI strings (the admin Plugins management tab). Merged into
// the OSS dictionaries at import time via the registerTranslations hook.
// Catalog-sourced text is English-only in schema v1. The tagline and
// description of the plugins known here are translated under catalog_text
// and shown while the catalog still sends the English they were made from;
// other catalog text, and names, render as sent.

import { registerTranslations } from "@/i18n";

registerTranslations("en", {
  plugins: {
    // Catalog text by plugin id. English is the catalog text these were
    // translated from: see localizeEntry in catalog.ts.
    catalog_text: {
      "accounts-payable": {
        tagline: "Track vendors, bills and purchase orders alongside what you invoice.",
        description:
          "Money going out, in the same place as money coming in: vendor records, bills against them, and purchase orders.\n\nNot built yet. It matters for small agencies and is mostly noise for solo freelancers, so we want to see real demand before building it. If you would use this, say so.",
      },
      "bank-statement-matching": {
        tagline: "Match the payments on your bank statement with open invoices.",
        description:
          "Upload the statement your bank offers, as CAMT.053, MT940 or OFX, and see which payment belongs to which invoice. The clear ones are recorded, the others you match by hand in a list.\n\nNot built yet. If you would use it, vote for it, and tell us on GitHub which file your bank offers, or whether you need a direct connection to your bank.",
      },
      "camt-import": {
        tagline: "Record the payments from your bank statement on your invoices.",
        description:
          "Upload a CAMT.053 statement, the XML file that banks in Europe offer for download. A payment that names the invoice number and pays exactly what is open is recorded with its date. Everything else is listed with the reason.\n\nOff until an admin turns it on. The file itself is not stored.",
      },
      france: {
        tagline: "Delivery of French e-invoices through an approved platform (planned).",
        description:
          "Planned: delivery of French e-invoices through an approved platform (plateforme agréée) connected to Inkvoice Cloud. It is not available yet, and enabling the plugin does not send anything over the French network.\n\nFactur-X output (EN 16931 profile), SIREN and SIRET fields on customers, the notes a French invoice needs and the franchise en base exemption are built into the self-hosted app today. Our French sample invoices are checked with version 1.4.0.04 of the rules that FNFE-MPE publishes. Inkvoice does not send the file to your platform, and your platform has the last word.",
      },
      "macos-timer": {
        tagline: "Start and stop your timer from the menu bar of your Mac.",
        description:
          "A small free app in the menu bar. Pick a project, start the timer, and the hours are in Inkvoice, ready for an invoice.\n\nNot built yet. The timer in the browser is enough for many people, so we want to see who would use a Mac app before we build one. If you would, vote for it.",
      },
      "mollie-payments": {
        tagline: "Take iDEAL, Bancontact and card payments with your own Mollie account.",
        description:
          "Add your own Mollie keys, and customers pay from the invoice link with the methods your account offers, such as iDEAL (which is becoming Wero), Bancontact and cards. The payment is recorded on the invoice by itself.\n\nNot built yet. If you would take payments through Mollie, vote for it.",
      },
      peppol: {
        tagline: "Send PEPPOL e-invoices without contracting your own access point.",
        description:
          "Sends your e-invoices over PEPPOL through Inkvoice Cloud's provider (peppol.sh), so you do not have to contract with a provider or operate an access point yourself. Sending only: receiving PEPPOL documents is not supported. Includes a monthly sending quota. The provider does not accept a sending company registered in France.\n\nThe PEPPOL format itself is built into the self-hosted app. This plugin only provides the managed sending path.",
      },
      "time-tracker": {
        tagline: "Track billable hours and turn them into invoices.",
        description:
          "Track time against projects with a live timer or manual entries, set billable rates per project, and generate a draft invoice from everything unbilled in one step.\n\nEnabled by default on new installs. Time entries live alongside your invoices in the same database, so nothing leaves your server.",
      },
    },
    tab: "Plugins",
    title: "Plugins",
    description: "Enable or disable optional extensions for your workspace.",
    empty: "No plugins available.",
    load_failed: "Could not load the plugin catalog: {{reason}}",
    enable: "Enable",
    disable: "Disable",
    switch_label: "Use this plugin",
    switch_on: "On",
    switch_off: "Off",
    switch_named: "Use {{name}}",
    enabled_toast: "Plugin enabled",
    disabled_toast: "Plugin disabled",
    search_placeholder: "Search plugins",
    filter_all: "All categories",
    filter_category: "Category",
    filter_billing: "Billing",
    filter_compliance: "Compliance",
    filter_productivity: "Productivity",
    filter_integrations: "Integrations",
    filter_reporting: "Reporting",
    status_all: "All",
    status_label: "Status",
    status_enabled: "Enabled",
    status_disabled: "Disabled",
    status_planned: "Planned",
    view_grid: "Grid",
    view_list: "List",
    view_label: "View",
    chip_planned: "Planned",
    chip_cloud_only: "Cloud only",
    chip_requires_feature: "Plan required",
    chip_requires_app_upgrade: "Update Inkvoice",
    chip_unavailable: "Not available",
    chip_not_in_build: "Not in this build",
    update_badge: "Update available",
    installed_version: "Installed",
    latest_version: "Latest",
    back: "Back to plugins",
    docs_link: "Documentation",
    source_link: "Source",
    vote_button: "I want this",
    votes_count_one: "{{count}} vote",
    votes_count_other: "{{count}} votes",
    vote_recorded: "Thanks, your vote was recorded.",
    vote_already: "You have already voted for this plugin.",
    vote_rejected: "This plugin is not open for votes right now.",
    vote_failed: "Your vote could not be recorded.",
    update_banner:
      "Version {{version}} is available. Upgrade Inkvoice to {{app}} or newer to get it.",
    view_release: "Release notes",
    footer_synced: "Catalog synced {{age}}",
    footer_off: "Catalog sync is off. Showing the plugins that came with this version.",
    footer_stale: "Showing a catalog from {{age}}; the last refresh failed: {{reason}}",
    footer_turn_on: "Turn on catalog sync",
    footer_published: "catalog from {{date}}",
    refresh_failed: "Could not refresh the plugin catalog: {{reason}}",
    footer_failed: "Using bundled catalog. Last sync failed: {{reason}}",
    catalog_error_blocked: "the address is not allowed",
    catalog_error_unreachable: "the catalog could not be reached",
    catalog_error_http: "the catalog server returned an error",
    catalog_error_too_large: "the response was too large",
    catalog_error_invalid: "the response was not a valid catalog",
    catalog_error_unknown: "an unknown error",
    footer_refresh: "Refresh",
    footer_turn_off: "Turn off catalog sync",
    time_just_now: "just now",
    time_minutes_ago: "{{count}} min ago",
    time_hours_ago: "{{count}} h ago",
    time_days_ago: "{{count}} d ago",
    detail_not_found: "This plugin is not in the catalog.",
    no_matches: "No plugins match the current search and filters.",
    clear_filters: "Clear filters",
  },
});

registerTranslations("tr", {
  plugins: {
    catalog_text: {
      "accounts-payable": {
        tagline:
          "Tedarikçileri, gelen faturaları ve satın alma siparişlerini kestiğiniz faturaların yanında takip edin.",
        description:
          "Giden para, gelen parayla aynı yerde: tedarikçi kayıtları, onlara ait faturalar ve satın alma siparişleri.\n\nHenüz geliştirilmedi. Küçük ajanslar için önemli, tek başına çalışan serbest çalışanlar içinse çoğunlukla gereksiz; bu yüzden geliştirmeden önce gerçek bir talep görmek istiyoruz. Kullanacaksanız bize bildirin.",
      },
      "bank-statement-matching": {
        tagline: "Banka ekstrenizdeki ödemeleri açık faturalarla eşleştirin.",
        description:
          "Bankanızın sunduğu ekstreyi CAMT.053, MT940 ya da OFX olarak yükleyin ve hangi ödemenin hangi faturaya ait olduğunu görün. Net olanlar kaydedilir, diğerlerini bir listede elle eşleştirirsiniz.\n\nHenüz geliştirilmedi. Kullanacaksanız oy verin ve bankanızın hangi dosyayı sunduğunu ya da bankanıza doğrudan bir bağlantıya ihtiyacınız olup olmadığını GitHub'da bize yazın.",
      },
      "camt-import": {
        tagline: "Banka ekstrenizdeki ödemeleri faturalarınıza kaydedin.",
        description:
          "Bir CAMT.053 ekstresi yükleyin; bu, Avrupa'daki bankaların indirmeye sunduğu XML dosyasıdır. Fatura numarasını içeren ve tam olarak kalan bakiyeyi ödeyen bir ödeme, tarihiyle birlikte kaydedilir. Geri kalan her şey nedeniyle birlikte listelenir.\n\nBir yönetici açana kadar kapalıdır. Dosyanın kendisi saklanmaz.",
      },
      france: {
        tagline: "Fransız e-faturalarının onaylı bir platform üzerinden iletilmesi (planlanıyor).",
        description:
          "Planlanıyor: Fransız e-faturalarının, Inkvoice Cloud'a bağlı onaylı bir platform (plateforme agréée) üzerinden iletilmesi. Henüz kullanıma açık değil ve eklentiyi etkinleştirmek Fransız ağı üzerinden hiçbir şey göndermez.\n\nFactur-X çıktısı (EN 16931 profili), müşterilerdeki SIREN ve SIRET alanları, bir Fransız faturasında bulunması gereken notlar ve franchise en base muafiyeti bugün kendi sunucunuzda çalışan uygulamada yerleşik olarak bulunur. Örnek Fransız faturalarımız, FNFE-MPE'nin yayımladığı kuralların 1.4.0.04 sürümüyle denetlenir. Inkvoice dosyayı platformunuza göndermez ve son sözü platformunuz söyler.",
      },
      "macos-timer": {
        tagline: "Zamanlayıcınızı Mac'inizin menü çubuğundan başlatın ve durdurun.",
        description:
          "Menü çubuğunda duran küçük, ücretsiz bir uygulama. Bir proje seçin, zamanlayıcıyı başlatın; saatler Inkvoice'ta, faturaya hazır olsun.\n\nHenüz geliştirilmedi. Tarayıcıdaki zamanlayıcı birçok kişiye yetiyor, bu yüzden geliştirmeden önce bir Mac uygulamasını kimlerin kullanacağını görmek istiyoruz. Siz kullanacaksanız oy verin.",
      },
      "mollie-payments": {
        tagline: "Kendi Mollie hesabınızla iDEAL, Bancontact ve kart ödemeleri alın.",
        description:
          "Kendi Mollie anahtarlarınızı ekleyin; müşterileriniz fatura bağlantısından, hesabınızın sunduğu yöntemlerle ödesin: örneğin iDEAL (Wero'ya dönüşüyor), Bancontact ve kartlar. Ödeme faturaya kendiliğinden kaydedilir.\n\nHenüz geliştirilmedi. Mollie üzerinden ödeme alacaksanız oy verin.",
      },
      peppol: {
        tagline: "Kendi erişim noktanız için sözleşme yapmadan PEPPOL e-faturaları gönderin.",
        description:
          "E-faturalarınızı Inkvoice Cloud'un sağlayıcısı (peppol.sh) aracılığıyla PEPPOL üzerinden gönderir; böylece bir sağlayıcıyla sözleşme yapmanız ya da kendiniz bir erişim noktası işletmeniz gerekmez. Yalnızca gönderme: PEPPOL belgelerini almak desteklenmez. Aylık gönderme kotası içerir. Sağlayıcı, Fransa'da kayıtlı bir gönderici şirketi kabul etmez.\n\nPEPPOL biçiminin kendisi kendi sunucunuzda çalışan uygulamada yerleşik olarak bulunur. Bu eklenti yalnızca yönetilen gönderme yolunu sağlar.",
      },
      "time-tracker": {
        tagline: "Faturalanabilir saatleri takip edin ve faturaya dönüştürün.",
        description:
          "Projelerde canlı sayaçla ya da elle girerek süre tutun, her proje için saatlik ücret belirleyin ve faturalanmamış tüm süreden tek adımda taslak fatura oluşturun.\n\nYeni kurulumlarda varsayılan olarak açıktır. Süre kayıtları faturalarınızla aynı veritabanında durur, hiçbir şey sunucunuzdan çıkmaz.",
      },
    },
    tab: "Eklentiler",
    title: "Eklentiler",
    description: "Çalışma alanınız için isteğe bağlı eklentileri açın veya kapatın.",
    empty: "Kullanılabilir eklenti yok.",
    load_failed: "Eklenti kataloğu yüklenemedi: {{reason}}",
    enable: "Etkinleştir",
    disable: "Devre dışı bırak",
    switch_label: "Bu eklentiyi kullan",
    switch_on: "Açık",
    switch_off: "Kapalı",
    switch_named: "{{name}} kullan",
    enabled_toast: "Eklenti etkinleştirildi",
    disabled_toast: "Eklenti devre dışı bırakıldı",
    search_placeholder: "Eklenti ara",
    filter_all: "Tüm kategoriler",
    filter_category: "Kategori",
    filter_billing: "Faturalama",
    filter_compliance: "Uyumluluk",
    filter_productivity: "Verimlilik",
    filter_integrations: "Entegrasyonlar",
    filter_reporting: "Raporlama",
    status_all: "Tümü",
    status_label: "Durum",
    status_enabled: "Etkin",
    status_disabled: "Devre dışı",
    status_planned: "Planlanan",
    view_grid: "Izgara",
    view_list: "Liste",
    view_label: "Görünüm",
    chip_planned: "Planlanan",
    chip_cloud_only: "Yalnızca bulut",
    chip_requires_feature: "Plan gerekli",
    chip_requires_app_upgrade: "Inkvoice güncelleyin",
    chip_unavailable: "Kullanılamıyor",
    chip_not_in_build: "Bu sürümde yok",
    update_badge: "Güncelleme var",
    installed_version: "Yüklü",
    latest_version: "Son sürüm",
    back: "Eklentilere dön",
    docs_link: "Belgeler",
    source_link: "Kaynak",
    vote_button: "Bunu istiyorum",
    votes_count_one: "{{count}} oy",
    votes_count_other: "{{count}} oy",
    vote_recorded: "Teşekkürler, oyunuz kaydedildi.",
    vote_already: "Bu eklenti için zaten oy verdiniz.",
    vote_rejected: "Bu eklenti şu anda oylamaya açık değil.",
    vote_failed: "Oyunuz kaydedilemedi.",
    update_banner:
      "Sürüm {{version}} hazır. Bunu almak için Inkvoice'u {{app}} veya daha yenisine yükseltin.",
    view_release: "Sürüm notları",
    footer_synced: "Katalog senkronize edildi: {{age}}",
    footer_off: "Katalog eşitleme kapalı. Bu sürümle gelen eklentiler gösteriliyor.",
    footer_stale: "{{age}} alınan katalog gösteriliyor; son yenileme başarısız: {{reason}}",
    footer_turn_on: "Katalog eşitlemeyi aç",
    footer_published: "{{date}} tarihli katalog",
    refresh_failed: "Eklenti kataloğu yenilenemedi: {{reason}}",
    footer_failed: "Paket kataloğu kullanılıyor. Son senkronizasyon başarısız: {{reason}}",
    catalog_error_blocked: "adrese izin verilmiyor",
    catalog_error_unreachable: "kataloğa ulaşılamadı",
    catalog_error_http: "katalog sunucusu hata döndürdü",
    catalog_error_too_large: "yanıt çok büyüktü",
    catalog_error_invalid: "yanıt geçerli bir katalog değildi",
    catalog_error_unknown: "bilinmeyen bir hata",
    footer_refresh: "Yenile",
    footer_turn_off: "Katalog eşitlemeyi kapat",
    time_just_now: "şimdi",
    time_minutes_ago: "{{count}} dk önce",
    time_hours_ago: "{{count}} sa önce",
    time_days_ago: "{{count}} g önce",
    detail_not_found: "Bu eklenti katalogda yok.",
    no_matches: "Arama ve filtrelerle eşleşen eklenti yok.",
    clear_filters: "Filtreleri temizle",
  },
});

registerTranslations("de", {
  plugins: {
    catalog_text: {
      "accounts-payable": {
        tagline:
          "Lieferanten, Eingangsrechnungen und Bestellungen neben Ihren Ausgangsrechnungen verwalten.",
        description:
          "Ausgehendes Geld am selben Ort wie eingehendes: Lieferantendaten, Rechnungen dazu und Bestellungen.\n\nNoch nicht entwickelt. Für kleine Agenturen wichtig, für Solo-Freelancer meist überflüssig, daher möchten wir vor der Entwicklung echte Nachfrage sehen. Wenn Sie es nutzen würden, sagen Sie es uns.",
      },
      "bank-statement-matching": {
        tagline: "Zahlungen auf Ihrem Bankauszug offenen Rechnungen zuordnen.",
        description:
          "Laden Sie den Auszug hoch, den Ihre Bank anbietet, als CAMT.053, MT940 oder OFX, und sehen Sie, welche Zahlung zu welcher Rechnung gehört. Die eindeutigen werden erfasst, die übrigen ordnen Sie in einer Liste von Hand zu.\n\nNoch nicht entwickelt. Wenn Sie es nutzen würden, stimmen Sie dafür ab und schreiben Sie uns auf GitHub, welche Datei Ihre Bank anbietet oder ob Sie eine direkte Verbindung zu Ihrer Bank brauchen.",
      },
      "camt-import": {
        tagline: "Zahlungen aus Ihrem Bankauszug auf Ihren Rechnungen erfassen.",
        description:
          "Laden Sie einen CAMT.053-Auszug hoch, die XML-Datei, die Banken in Europa zum Download anbieten. Eine Zahlung, die die Rechnungsnummer nennt und genau den offenen Betrag begleicht, wird mit ihrem Datum erfasst. Alles andere wird mit dem Grund aufgelistet.\n\nAusgeschaltet, bis ein Admin es einschaltet. Die Datei selbst wird nicht gespeichert.",
      },
      france: {
        tagline: "Zustellung französischer E-Rechnungen über eine zugelassene Plattform (geplant).",
        description:
          "Geplant: die Zustellung französischer E-Rechnungen über eine zugelassene Plattform (plateforme agréée), die mit Inkvoice Cloud verbunden ist. Sie ist noch nicht verfügbar, und das Aktivieren des Plugins sendet nichts über das französische Netz.\n\nFactur-X-Ausgabe (Profil EN 16931), SIREN- und SIRET-Felder bei Kunden, die Hinweise, die eine französische Rechnung braucht, und die Befreiung „franchise en base“ sind heute in die selbst gehostete App integriert. Unsere französischen Musterrechnungen werden mit Version 1.4.0.04 der Regeln geprüft, die FNFE-MPE veröffentlicht. Inkvoice sendet die Datei nicht an Ihre Plattform, und Ihre Plattform hat das letzte Wort.",
      },
      "macos-timer": {
        tagline: "Ihren Timer in der Menüleiste Ihres Macs starten und stoppen.",
        description:
          "Eine kleine kostenlose App in der Menüleiste. Wählen Sie ein Projekt, starten Sie den Timer, und die Stunden sind in Inkvoice, bereit für eine Rechnung.\n\nNoch nicht entwickelt. Der Timer im Browser reicht vielen aus, daher möchten wir vor der Entwicklung sehen, wer eine Mac-App nutzen würde. Wenn Sie dazugehören, stimmen Sie dafür ab.",
      },
      "mollie-payments": {
        tagline: "iDEAL-, Bancontact- und Kartenzahlungen mit Ihrem eigenen Mollie-Konto annehmen.",
        description:
          "Hinterlegen Sie Ihre eigenen Mollie-Schlüssel, und Kunden zahlen über den Rechnungslink mit den Zahlungsarten, die Ihr Konto anbietet, zum Beispiel iDEAL (das zu Wero wird), Bancontact und Karten. Die Zahlung wird automatisch auf der Rechnung erfasst.\n\nNoch nicht entwickelt. Wenn Sie Zahlungen über Mollie annehmen würden, stimmen Sie dafür ab.",
      },
      peppol: {
        tagline:
          "PEPPOL-E-Rechnungen senden, ohne einen Vertrag für einen eigenen Access Point zu schließen.",
        description:
          "Sendet Ihre E-Rechnungen über PEPPOL mit dem Anbieter von Inkvoice Cloud (peppol.sh), sodass Sie weder einen Vertrag mit einem Anbieter schließen noch selbst einen Access Point betreiben müssen. Nur Versand: Der Empfang von PEPPOL-Dokumenten wird nicht unterstützt. Mit monatlichem Kontingent für den Versand. Der Anbieter akzeptiert kein sendendes Unternehmen, das in Frankreich registriert ist.\n\nDas PEPPOL-Format selbst ist in die selbst gehostete App integriert. Dieses Plugin stellt nur den verwalteten Versandweg bereit.",
      },
      "time-tracker": {
        tagline: "Abrechenbare Stunden erfassen und in Rechnungen umwandeln.",
        description:
          "Erfassen Sie Zeiten für Projekte mit Live-Timer oder manuellen Einträgen, legen Sie Stundensätze pro Projekt fest und erstellen Sie in einem Schritt einen Rechnungsentwurf aus allem, was noch nicht abgerechnet ist.\n\nBei Neuinstallationen standardmäßig aktiviert. Zeiteinträge liegen in derselben Datenbank wie Ihre Rechnungen, nichts verlässt Ihren Server.",
      },
    },
    tab: "Plugins",
    title: "Plugins",
    description: "Optionale Erweiterungen für Ihren Arbeitsbereich aktivieren oder deaktivieren.",
    empty: "Keine Plugins verfügbar.",
    load_failed: "Der Plugin-Katalog konnte nicht geladen werden: {{reason}}",
    enable: "Aktivieren",
    disable: "Deaktivieren",
    switch_label: "Dieses Plugin verwenden",
    switch_on: "An",
    switch_off: "Aus",
    switch_named: "{{name}} verwenden",
    enabled_toast: "Plugin aktiviert",
    disabled_toast: "Plugin deaktiviert",
    search_placeholder: "Plugins durchsuchen",
    filter_all: "Alle Kategorien",
    filter_category: "Kategorie",
    filter_billing: "Fakturierung",
    filter_compliance: "Compliance",
    filter_productivity: "Produktivität",
    filter_integrations: "Integrationen",
    filter_reporting: "Berichte",
    status_all: "Alle",
    status_label: "Status",
    status_enabled: "Aktiv",
    status_disabled: "Inaktiv",
    status_planned: "Geplant",
    view_grid: "Raster",
    view_list: "Liste",
    view_label: "Ansicht",
    chip_planned: "Geplant",
    chip_cloud_only: "Nur Cloud",
    chip_requires_feature: "Plan erforderlich",
    chip_requires_app_upgrade: "Inkvoice aktualisieren",
    chip_unavailable: "Nicht verfügbar",
    chip_not_in_build: "Nicht in diesem Build",
    update_badge: "Update verfügbar",
    installed_version: "Installiert",
    latest_version: "Neueste",
    back: "Zurück zu den Plugins",
    docs_link: "Dokumentation",
    source_link: "Quelle",
    vote_button: "Das möchte ich",
    votes_count_one: "{{count}} Stimme",
    votes_count_other: "{{count}} Stimmen",
    vote_recorded: "Danke, Ihre Stimme wurde erfasst.",
    vote_already: "Sie haben für dieses Plugin bereits abgestimmt.",
    vote_rejected: "Dieses Plugin steht derzeit nicht zur Abstimmung.",
    vote_failed: "Ihre Stimme konnte nicht erfasst werden.",
    update_banner:
      "Version {{version}} ist verfügbar. Führen Sie ein Upgrade auf Inkvoice {{app}} oder neuer durch, um sie zu erhalten.",
    view_release: "Versionshinweise",
    footer_synced: "Katalog synchronisiert: {{age}}",
    footer_off:
      "Der Katalogabgleich ist aus. Angezeigt werden die Plugins, die mit dieser Version kamen.",
    footer_stale:
      "Katalog von {{age}} wird angezeigt; die letzte Aktualisierung schlug fehl: {{reason}}",
    footer_turn_on: "Katalogabgleich einschalten",
    footer_published: "Katalog vom {{date}}",
    refresh_failed: "Der Plugin-Katalog konnte nicht aktualisiert werden: {{reason}}",
    footer_failed:
      "Mitgelieferter Katalog wird verwendet. Letzte Synchronisierung fehlgeschlagen: {{reason}}",
    catalog_error_blocked: "die Adresse ist nicht zulässig",
    catalog_error_unreachable: "der Katalog war nicht erreichbar",
    catalog_error_http: "der Katalogserver hat einen Fehler gemeldet",
    catalog_error_too_large: "die Antwort war zu groß",
    catalog_error_invalid: "die Antwort war kein gültiger Katalog",
    catalog_error_unknown: "ein unbekannter Fehler",
    footer_refresh: "Aktualisieren",
    footer_turn_off: "Katalogabgleich ausschalten",
    time_just_now: "gerade jetzt",
    time_minutes_ago: "vor {{count}} Min.",
    time_hours_ago: "vor {{count}} Std.",
    time_days_ago: "vor {{count}} Tg.",
    detail_not_found: "Dieses Plugin ist nicht im Katalog.",
    no_matches: "Keine Plugins entsprechen der aktuellen Suche und den Filtern.",
    clear_filters: "Filter zurücksetzen",
  },
});

registerTranslations("es", {
  plugins: {
    catalog_text: {
      "accounts-payable": {
        tagline:
          "Gestione proveedores, facturas recibidas y órdenes de compra junto a lo que factura.",
        description:
          "El dinero que sale, en el mismo lugar que el que entra: fichas de proveedores, sus facturas y órdenes de compra.\n\nAún no está desarrollado. Es importante para agencias pequeñas y casi irrelevante para quienes trabajan por su cuenta, así que queremos ver una demanda real antes de construirlo. Si lo usaría, díganoslo.",
      },
      "bank-statement-matching": {
        tagline: "Concilie los pagos de su extracto bancario con las facturas abiertas.",
        description:
          "Suba el extracto que ofrece su banco, en CAMT.053, MT940 u OFX, y vea qué pago corresponde a qué factura. Los claros se registran y los demás los empareja usted a mano en una lista.\n\nAún no está desarrollado. Si lo usaría, vote por él y díganos en GitHub qué archivo ofrece su banco o si necesita una conexión directa con su banco.",
      },
      "camt-import": {
        tagline: "Registre en sus facturas los pagos de su extracto bancario.",
        description:
          "Suba un extracto CAMT.053, el archivo XML que los bancos de Europa ofrecen para descargar. Un pago que indica el número de factura y paga exactamente lo pendiente se registra con su fecha. Todo lo demás aparece en una lista con el motivo.\n\nDesactivado hasta que un administrador lo active. El archivo en sí no se guarda.",
      },
      france: {
        tagline:
          "Entrega de facturas electrónicas francesas a través de una plataforma autorizada (planificada).",
        description:
          "Planificado: la entrega de facturas electrónicas francesas a través de una plataforma autorizada (plateforme agréée) conectada a Inkvoice Cloud. Aún no está disponible, y activar el plugin no envía nada por la red francesa.\n\nLa salida Factur-X (perfil EN 16931), los campos SIREN y SIRET en los clientes, las menciones que necesita una factura francesa y la exención franchise en base ya vienen integrados hoy en la aplicación autoalojada. Nuestras facturas francesas de ejemplo se comprueban con la versión 1.4.0.04 de las reglas que publica FNFE-MPE. Inkvoice no envía el archivo a su plataforma, y su plataforma tiene la última palabra.",
      },
      "macos-timer": {
        tagline: "Inicie y detenga su temporizador desde la barra de menús de su Mac.",
        description:
          "Una pequeña aplicación gratuita en la barra de menús. Elija un proyecto, inicie el temporizador y las horas quedan en Inkvoice, listas para una factura.\n\nAún no está desarrollada. A muchas personas les basta el temporizador del navegador, así que queremos ver quién usaría una aplicación para Mac antes de crearla. Si usted la usaría, vote por ella.",
      },
      "mollie-payments": {
        tagline: "Cobre con iDEAL, Bancontact y tarjeta con su propia cuenta de Mollie.",
        description:
          "Añada sus propias claves de Mollie y sus clientes pagan desde el enlace de la factura con los métodos que ofrece su cuenta, como iDEAL (que pasa a ser Wero), Bancontact y tarjetas. El pago se registra solo en la factura.\n\nAún no está desarrollado. Si cobraría a través de Mollie, vote por él.",
      },
      peppol: {
        tagline: "Envíe facturas electrónicas PEPPOL sin contratar su propio punto de acceso.",
        description:
          "Envía sus facturas electrónicas por PEPPOL a través del proveedor de Inkvoice Cloud (peppol.sh), para que no tenga que contratar a un proveedor ni operar usted mismo un punto de acceso. Solo envío: no se admite la recepción de documentos PEPPOL. Incluye una cuota mensual de envío. El proveedor no acepta como remitente a una empresa registrada en Francia.\n\nEl formato PEPPOL ya viene integrado en la aplicación autoalojada. Este plugin solo aporta la vía de envío gestionada.",
      },
      "time-tracker": {
        tagline: "Registre las horas facturables y conviértalas en facturas.",
        description:
          "Registre el tiempo por proyecto con un cronómetro en directo o con entradas manuales, defina tarifas por proyecto y genere en un paso un borrador de factura con todo lo que queda sin facturar.\n\nActivado de forma predeterminada en las instalaciones nuevas. Los registros de tiempo se guardan junto a sus facturas en la misma base de datos, así que nada sale de su servidor.",
      },
    },
    tab: "Plugins",
    title: "Plugins",
    description: "Active o desactive extensiones opcionales para su espacio de trabajo.",
    empty: "No hay plugins disponibles.",
    load_failed: "No se pudo cargar el catálogo de plugins: {{reason}}",
    enable: "Activar",
    disable: "Desactivar",
    switch_label: "Usar este plugin",
    switch_on: "Activado",
    switch_off: "Desactivado",
    switch_named: "Usar {{name}}",
    enabled_toast: "Plugin activado",
    disabled_toast: "Plugin desactivado",
    search_placeholder: "Buscar plugins",
    filter_all: "Todas las categorías",
    filter_category: "Categoría",
    filter_billing: "Facturación",
    filter_compliance: "Cumplimiento",
    filter_productivity: "Productividad",
    filter_integrations: "Integraciones",
    filter_reporting: "Informes",
    status_all: "Todos",
    status_label: "Estado",
    status_enabled: "Activados",
    status_disabled: "Desactivados",
    status_planned: "Planificados",
    view_grid: "Cuadrícula",
    view_list: "Lista",
    view_label: "Vista",
    chip_planned: "Planificado",
    chip_cloud_only: "Solo cloud",
    chip_requires_feature: "Requiere plan",
    chip_requires_app_upgrade: "Actualice Inkvoice",
    chip_unavailable: "No disponible",
    chip_not_in_build: "No está en esta compilación",
    update_badge: "Actualización disponible",
    installed_version: "Instalado",
    latest_version: "Última",
    back: "Volver a los plugins",
    docs_link: "Documentación",
    source_link: "Código fuente",
    vote_button: "Lo quiero",
    votes_count_one: "{{count}} voto",
    votes_count_other: "{{count}} votos",
    vote_recorded: "Gracias, su voto se ha registrado.",
    vote_already: "Ya ha votado por este plugin.",
    vote_rejected: "Este plugin no está abierto a votos ahora mismo.",
    vote_failed: "No se pudo registrar su voto.",
    update_banner:
      "La versión {{version}} está disponible. Actualice Inkvoice a {{app}} o superior para obtenerla.",
    view_release: "Notas de la versión",
    footer_synced: "Catálogo sincronizado {{age}}",
    footer_off:
      "La sincronización del catálogo está desactivada. Se muestran los plugins incluidos en esta versión.",
    footer_stale: "Mostrando un catálogo de {{age}}; la última actualización falló: {{reason}}",
    footer_turn_on: "Activar la sincronización del catálogo",
    footer_published: "catálogo del {{date}}",
    refresh_failed: "No se pudo actualizar el catálogo de plugins: {{reason}}",
    footer_failed: "Usando el catálogo incluido. La última sincronización falló: {{reason}}",
    catalog_error_blocked: "la dirección no está permitida",
    catalog_error_unreachable: "no se pudo acceder al catálogo",
    catalog_error_http: "el servidor del catálogo devolvió un error",
    catalog_error_too_large: "la respuesta era demasiado grande",
    catalog_error_invalid: "la respuesta no era un catálogo válido",
    catalog_error_unknown: "un error desconocido",
    footer_refresh: "Actualizar",
    footer_turn_off: "Desactivar la sincronización del catálogo",
    time_just_now: "justo ahora",
    time_minutes_ago: "hace {{count}} min",
    time_hours_ago: "hace {{count}} h",
    time_days_ago: "hace {{count}} d",
    detail_not_found: "Este plugin no está en el catálogo.",
    no_matches: "Ningún plugin coincide con la búsqueda y los filtros actuales.",
    clear_filters: "Borrar filtros",
  },
});

registerTranslations("fr", {
  plugins: {
    catalog_text: {
      "accounts-payable": {
        tagline:
          "Suivez fournisseurs, factures reçues et bons de commande à côté de ce que vous facturez.",
        description:
          "L'argent qui sort, au même endroit que l'argent qui entre : fiches fournisseurs, factures associées et bons de commande.\n\nPas encore développé. C'est utile pour les petites agences et surtout superflu pour les freelances solo, donc nous voulons constater une vraie demande avant de le construire. Si vous comptez l'utiliser, dites-le-nous.",
      },
      "bank-statement-matching": {
        tagline: "Rapprochez les paiements de votre relevé bancaire des factures ouvertes.",
        description:
          "Téléversez le relevé que propose votre banque, en CAMT.053, MT940 ou OFX, et voyez quel paiement correspond à quelle facture. Les paiements clairs sont enregistrés, les autres, vous les rapprochez à la main dans une liste.\n\nPas encore développé. Si vous comptez l'utiliser, votez pour lui et dites-nous sur GitHub quel fichier votre banque propose, ou si vous avez besoin d'une connexion directe à votre banque.",
      },
      "camt-import": {
        tagline: "Enregistrez sur vos factures les paiements de votre relevé bancaire.",
        description:
          "Téléversez un relevé CAMT.053, le fichier XML que les banques en Europe proposent au téléchargement. Un paiement qui indique le numéro de facture et règle exactement le restant dû est enregistré avec sa date. Tout le reste est listé avec la raison.\n\nDésactivé jusqu'à ce qu'un administrateur l'active. Le fichier lui-même n'est pas conservé.",
      },
      france: {
        tagline:
          "Acheminement des factures électroniques françaises via une plateforme agréée (planifié).",
        description:
          "Planifié : l'acheminement des factures électroniques françaises via une plateforme agréée connectée à Inkvoice Cloud. Il n'est pas encore disponible, et activer le plugin n'envoie rien sur le réseau français.\n\nLa sortie Factur-X (profil EN 16931), les champs SIREN et SIRET des clients, les mentions qu'exige une facture française et l'exonération de la franchise en base sont intégrés dès aujourd'hui à l'application auto-hébergée. Nos exemples de factures françaises sont vérifiés avec la version 1.4.0.04 des règles que publie la FNFE-MPE. Inkvoice n'envoie pas le fichier à votre plateforme, et c'est elle qui a le dernier mot.",
      },
      "macos-timer": {
        tagline: "Démarrez et arrêtez votre minuteur depuis la barre des menus de votre Mac.",
        description:
          "Une petite application gratuite dans la barre des menus. Choisissez un projet, démarrez le minuteur, et les heures sont dans Inkvoice, prêtes pour une facture.\n\nPas encore développée. Le minuteur du navigateur suffit à beaucoup de personnes, donc nous voulons voir qui utiliserait une application Mac avant de la construire. Si c'est votre cas, votez pour elle.",
      },
      "mollie-payments": {
        tagline:
          "Encaissez les paiements iDEAL, Bancontact et par carte avec votre propre compte Mollie.",
        description:
          "Ajoutez vos propres clés Mollie, et vos clients paient depuis le lien de la facture avec les moyens de paiement proposés par votre compte, comme iDEAL (qui devient Wero), Bancontact et les cartes. Le paiement s'enregistre tout seul sur la facture.\n\nPas encore développé. Si vous comptez encaisser des paiements via Mollie, votez pour lui.",
      },
      peppol: {
        tagline:
          "Envoyez des factures électroniques PEPPOL sans contrat pour votre propre point d'accès.",
        description:
          "Envoie vos factures électroniques sur PEPPOL via le prestataire d'Inkvoice Cloud (peppol.sh), pour que vous n'ayez ni à signer avec un prestataire ni à exploiter vous-même un point d'accès. Envoi uniquement : la réception de documents PEPPOL n'est pas prise en charge. Comprend un quota mensuel d'envoi. Le prestataire n'accepte pas d'entreprise émettrice immatriculée en France.\n\nLe format PEPPOL lui-même est intégré à l'application auto-hébergée. Ce plugin fournit uniquement la voie d'envoi gérée.",
      },
      "time-tracker": {
        tagline: "Suivez les heures facturables et transformez-les en factures.",
        description:
          "Suivez le temps passé sur vos projets avec un chronomètre en direct ou des saisies manuelles, fixez des taux horaires par projet et créez en une étape un brouillon de facture à partir de tout ce qui n'est pas encore facturé.\n\nActivé par défaut sur les nouvelles installations. Les saisies de temps sont stockées avec vos factures dans la même base de données, rien ne quitte votre serveur.",
      },
    },
    tab: "Plugins",
    title: "Plugins",
    description: "Activez ou désactivez les extensions optionnelles de votre espace de travail.",
    empty: "Aucun plugin disponible.",
    load_failed: "Impossible de charger le catalogue des plugins : {{reason}}",
    enable: "Activer",
    disable: "Désactiver",
    switch_label: "Utiliser ce plugin",
    switch_on: "Activé",
    switch_off: "Désactivé",
    switch_named: "Utiliser {{name}}",
    enabled_toast: "Plugin activé",
    disabled_toast: "Plugin désactivé",
    search_placeholder: "Rechercher des plugins",
    filter_all: "Toutes les catégories",
    filter_category: "Catégorie",
    filter_billing: "Facturation",
    filter_compliance: "Conformité",
    filter_productivity: "Productivité",
    filter_integrations: "Intégrations",
    filter_reporting: "Rapports",
    status_all: "Tous",
    status_label: "Statut",
    status_enabled: "Activés",
    status_disabled: "Désactivés",
    status_planned: "Planifiés",
    view_grid: "Grille",
    view_list: "Liste",
    view_label: "Affichage",
    chip_planned: "Planifié",
    chip_cloud_only: "Cloud uniquement",
    chip_requires_feature: "Plan requis",
    chip_requires_app_upgrade: "Mettre à jour Inkvoice",
    chip_unavailable: "Non disponible",
    chip_not_in_build: "Absent de cette version",
    update_badge: "Mise à jour disponible",
    installed_version: "Installé",
    latest_version: "Dernière",
    back: "Retour aux plugins",
    docs_link: "Documentation",
    source_link: "Source",
    vote_button: "Je le veux",
    votes_count_one: "{{count}} vote",
    votes_count_other: "{{count}} votes",
    vote_recorded: "Merci, votre vote a été enregistré.",
    vote_already: "Vous avez déjà voté pour ce plugin.",
    vote_rejected: "Ce plugin n'est pas ouvert aux votes pour le moment.",
    vote_failed: "Votre vote n'a pas pu être enregistré.",
    update_banner:
      "La version {{version}} est disponible. Mettez Inkvoice à jour vers {{app}} ou plus récent pour l'obtenir.",
    view_release: "Notes de version",
    footer_synced: "Catalogue synchronisé {{age}}",
    footer_off:
      "La synchronisation du catalogue est désactivée. Les plugins affichés sont ceux livrés avec cette version.",
    footer_stale:
      "Catalogue datant de {{age}} affiché ; la dernière actualisation a échoué : {{reason}}",
    footer_turn_on: "Activer la synchronisation du catalogue",
    footer_published: "catalogue du {{date}}",
    refresh_failed: "Impossible d'actualiser le catalogue de plugins : {{reason}}",
    footer_failed: "Catalogue intégré utilisé. Échec de la dernière synchronisation : {{reason}}",
    catalog_error_blocked: "l'adresse n'est pas autorisée",
    catalog_error_unreachable: "le catalogue est injoignable",
    catalog_error_http: "le serveur du catalogue a renvoyé une erreur",
    catalog_error_too_large: "la réponse était trop volumineuse",
    catalog_error_invalid: "la réponse n'était pas un catalogue valide",
    catalog_error_unknown: "une erreur inconnue",
    footer_refresh: "Actualiser",
    footer_turn_off: "Désactiver la synchronisation du catalogue",
    time_just_now: "à l'instant",
    time_minutes_ago: "il y a {{count}} min",
    time_hours_ago: "il y a {{count}} h",
    time_days_ago: "il y a {{count}} j",
    detail_not_found: "Ce plugin n'est pas dans le catalogue.",
    no_matches: "Aucun plugin ne correspond à la recherche et aux filtres actuels.",
    clear_filters: "Réinitialiser les filtres",
  },
});
