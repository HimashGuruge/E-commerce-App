import mongoose from "mongoose";

const siteConfigSchema = new mongoose.Schema(
  {
    brandName: { type: String, default: "MYBRAND" },
    iconLetter: { type: String, default: "M" },
    logo: { type: String, default: "" },
    primaryColor: { type: String, default: "#F85606" },
    chatWidgetColor: { type: String, default: "#F85606" },
    // Admin panel (dashboard console) accent color. Empty string = follow
    // the store primary color. Never affects the storefront.
    adminTheme: { type: String, default: "" },
    fontFamily: { type: String, default: "Inter, system-ui, -apple-system, sans-serif" },
    fontUrl: { type: String, default: "" },
    tagline: { type: String, default: "" },
    // First-time setup wizard state. False until an admin completes the
    // first-install onboarding flow; never reset automatically.
    setupCompleted: { type: Boolean, default: false },
    setupCompletedAt: { type: Date, default: null },
    footerCompanyName: { type: String, default: "BrandName Inc." },
    footerSupportEmail: { type: String, default: "support@brand.com" },
    footerDescription: { type: String, default: "" },
    footerAddress: { type: String, default: "123 Commerce Street, Business District, Colombo 01, Sri Lanka" },
    footerPhone: { type: String, default: "+94 11 234 5678" },
    footerBg: { type: String, default: "#0f172a" },
    footerTextColor: { type: String, default: "#cbd5e1" },
    footerHeadingColor: { type: String, default: "#ffffff" },
    footerLinkHoverColor: { type: String, default: "#ffffff" },
    footerIconColor: { type: String, default: "var(--color-brand-400, #f97316)" },
    footerFontSize: { type: String, default: "0.875rem" },
    footerFontFamily: { type: String, default: "" },
    footerLogo: { type: String, default: "" },
    socialEnabled: {
      facebook: { type: Boolean, default: true },
      instagram: { type: Boolean, default: true },
      twitter: { type: Boolean, default: true },
      youtube: { type: Boolean, default: false },
      tiktok: { type: Boolean, default: false },
    },
    social: {
      facebook: { type: String, default: "" },
      instagram: { type: String, default: "" },
      twitter: { type: String, default: "" },
      youtube: { type: String, default: "" },
      tiktok: { type: String, default: "" },
    },
    metaTitle: { type: String, default: "" },
    metaDescription: { type: String, default: "" },
    emailFromName: { type: String, default: "" },
    emailFromAddress: { type: String, default: "" },
    emailProvider: { type: String, default: "smtp" },
    smtpHost: { type: String, default: "smtp.gmail.com" },
    smtpPort: { type: Number, default: 587 },
    smtpUser: { type: String, default: "" },
    smtpPass: { type: String, default: "" },
    gmailEmail: { type: String, default: "" },
    gmailClientId: { type: String, default: "" },
    gmailClientSecret: { type: String, default: "" },
    gmailRefreshToken: { type: String, default: "" },
    navbarBg: { type: String, default: "#ffffff" },
    navbarText: { type: String, default: "#475569" },
    navbarBorder: { type: String, default: "#f1f5f9" },
    topbarBg: { type: String, default: "#f5f5f5" },
    topbarText: { type: String, default: "#737373" },
    navbar: {
      height: { type: Number, default: 60 },
      logoSize: { type: Number, default: 36 },
      brandTextSize: { type: Number, default: 20 },
      brandTextColor: { type: String, default: "" },
      searchBg: { type: String, default: "#ffffff" },
      searchBorder: { type: String, default: "#e2e8f0" },
      searchText: { type: String, default: "#0f172a" },
      searchBtnBg: { type: String, default: "" },
      searchBtnText: { type: String, default: "#ffffff" },
      cartColor: { type: String, default: "" },
      loginColor: { type: String, default: "#475569" },
      signupBtnBg: { type: String, default: "" },
      signupBtnText: { type: String, default: "#ffffff" },
      letterSize: { type: Number, default: 18 },
      letterColor: { type: String, default: "#ffffff" },
      logoBg: { type: String, default: "#f97316" },
      sellerLinkEnabled: { type: Boolean, default: true },
      sellerLinkColor: { type: String, default: "" },
    },
    shipping: {
      courierName: { type: String, default: "Domex" },
      standardName: { type: String, default: "Domex Standard" },
      standardCost: { type: Number, default: 330 },
      standardDaysMin: { type: Number, default: 5 },
      standardDaysMax: { type: Number, default: 11 },
      freeThreshold: { type: Number, default: 10000 },
    },
    announcement: {
      speed: { type: Number, default: 12 },
      bgColor: { type: String, default: "#F85606" },
      textColor: { type: String, default: "#ffffff" },
      fontFamily: { type: String, default: "" },
      fontUrl: { type: String, default: "" },
      gradient: {
        enabled: { type: Boolean, default: false },
        from: { type: String, default: "#FF8A3D" },
        to: { type: String, default: "#C2410C" },
      },
      bgOpacity: { type: Number, default: 100 },
      padding: { type: Number, default: 8 },
      borderColor: { type: String, default: "#ffffff" },
      borderWidth: { type: Number, default: 0 },
      borderRadius: { type: Number, default: 0 },
    },
    newsletter: {
      enabled: { type: Boolean, default: true },
      bgColor: { type: String, default: "#F85606" },
      textColor: { type: String, default: "#ffffff" },
      buttonBg: { type: String, default: "#0f172a" },
      buttonText: { type: String, default: "#ffffff" },
      iconColor: { type: String, default: "#ffffff" },
      title: { type: String, default: "Subscribe & get 10% off your first order!" },
      placeholder: { type: String, default: "Enter your email" },
      buttonLabel: { type: String, default: "Subscribe" },
    },
    returnPolicy: {
      enabled: { type: Boolean, default: true },
      windowDays: { type: Number, default: 7 },
      policyText: { type: String, default: "Items can be returned within 7 days of delivery if they are unused and in original packaging." },
      conditions: { type: String, default: "- Item must be unused\n- Original packaging required\n- Proof of purchase needed\n- Custom/personalized items not eligible" },
      refundDays: { type: Number, default: 5 },
      refundDaysText: { type: String, default: "Refunds are processed within 5 business days after we receive and inspect the returned item." },
      restockingFee: { type: Number, default: 0 },
      restockingFeeText: { type: String, default: "No restocking fee applies." },
      shippingCostPaidBy: { type: String, enum: ["store", "customer"], default: "customer" },
      shippingCostText: { type: String, default: "Return shipping cost is borne by the customer." },
      exchangesAllowed: { type: Boolean, default: false },
      processDescription: { type: String, default: "Contact our support team through the chat. An agent will guide you through the return process." },
    },
    appPromo: {
      enabled: { type: Boolean, default: true },
      title: { type: String, default: "Scan with mobile" },
      description: { type: String, default: "Download app to enjoy discounts" },
      badgeText: { type: String, default: "App Exclusive" },
    },
    sellerDefaults: {
      rating: { type: Number, default: 90 },
      shipOnTime: { type: Number, default: 96 },
      chatResponseLabel: { type: String, default: "not enough data" },
      },
    commissionPayment: {
      // Shown to sellers who remit their commission in "seller_pays" mode.
      // Admin can free-text full instructions (bank details, IBAN, schedule).
      instructions: { type: String, default: "" },
    },
    // Platform-wide commission defaults. defaultRate is applied to a seller
    // on FIRST approval only, and only when no explicit rate was ever set.
    // 0 = factory default (old behaviour: sellers start at 0% until an admin
    // sets a rate per seller or opts into a default here).
    commission: {
      defaultRate: { type: Number, default: 0 },
    },
      filterPanel: {
        sort: { type: Boolean, default: true },
        price: { type: Boolean, default: true },
        rating: { type: Boolean, default: true },
        availability: { type: Boolean, default: true },
        readyToShip: { type: Boolean, default: true },
        categories: { type: Boolean, default: true },
        sortBox: {
          headingColor: { type: String, default: "" },
          optionColor: { type: String, default: "" },
          activeColor: { type: String, default: "" },
          activeBgColor: { type: String, default: "" },
          borderColor: { type: String, default: "" },
          fontSize: { type: Number, default: 0 },
        },
      },
      flashSale: {
        title: { type: String, default: "On Sale Now" },
        emoji: { type: String, default: "" },
        color: { type: String, default: "" },
        fontFamily: { type: String, default: "" },
        fontUrl: { type: String, default: "" },
        fontSize: { type: Number, default: 0 },
        buttonText: { type: String, default: "Shop All Products" },
        buttonColor: { type: String, default: "" },
        buttonBorderColor: { type: String, default: "" },
        timerEnabled: { type: Boolean, default: false },
        timerText: { type: String, default: "Ends in" },
        endsAt: { type: Date, default: null },
      },
      shopHeader: {
        badgeText: { type: String, default: "Handpicked Styles" },
        badgeColor: { type: String, default: "" },
        badgeBg: { type: String, default: "" },
        badgeBorder: { type: String, default: "" },
        title: { type: String, default: "All Products" },
        titleColor: { type: String, default: "" },
        fontFamily: { type: String, default: "" },
        fontUrl: { type: String, default: "" },
        titleFontSize: { type: Number, default: 0 },
        countColor: { type: String, default: "" },
        countFontSize: { type: Number, default: 0 },
        // ---- Tier-1 extras ----
        showBadge: { type: Boolean, default: true },
        showCount: { type: Boolean, default: true },
        align: { type: String, default: "center" }, // center | left | right
        badgeIcon: { type: String, default: "none" }, // none | sparkles | zap | star | truck | tag
        badgeIconColor: { type: String, default: "" }, // '' = follow badge text color
        titleAccent: { type: String, default: "" }, // '' = off, else hex color
        viewAllEnabled: { type: Boolean, default: false },
        viewAllText: { type: String, default: "View All Products" },
        viewAllColor: { type: String, default: "" }, // '' = brand color
        viewAllBg: { type: String, default: "" }, // '' = solid brand button
        viewAllBorder: { type: String, default: "" },
      },
      rightSidebar: {
        // Home page right column widgets. `categories` is an ordered list of
        // Category ids; empty list = fall back to the first 8 active categories.
        categoriesEnabled: { type: Boolean, default: true },
        trendingEnabled: { type: Boolean, default: true },
        recentlyViewedEnabled: { type: Boolean, default: true },
        categories: { type: [String], default: [] },
      },
  },
  { timestamps: true }
);

const SiteConfig = mongoose.model("SiteConfig", siteConfigSchema);
export default SiteConfig;
