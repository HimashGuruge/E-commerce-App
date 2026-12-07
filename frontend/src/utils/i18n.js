const STORAGE_KEY = "language";
const supported = ["en", "si"];

export const translations = {
  en: {
    search: "Search",
    searchBtn: "SEARCH",
    login: "Login",
    signUp: "Sign Up",
    becomeSeller: "Become a Seller",
    sellerCenter: "Seller Center",
    helpSupport: "Help & Support",
    shopNow: "Shop Now",
    myOrders: "My Orders",
    myWishlist: "My Wishlist",
    logout: "Logout",
    contactUs: "Contact Us",
    languageEnglish: "EN / English",
    languageSinhala: "SI / Sinhala",
  },
  si: {
    search: "සෙවීම",
    searchBtn: "සෙවන්න",
    login: "ඇතුළු වන්න",
    signUp: "ලියාපදි වන්න",
    becomeSeller: "විකුණන්න",
    sellerCenter: "විකුණුම කේන්ටරය",
    helpSupport: "සහාය",
    shopNow: "හොයා වෙළඳපල",
    myOrders: "මගේ ඇණවුම්",
    myWishlist: "මගේ කැමැති ලැයිස්ත",
    logout: "ඉවත් වන්න",
    contactUs: "අප හා සම්බන්ධ වන්න",
    languageEnglish: "EN / English",
    languageSinhala: "SI / සිංහල",
  },
};

export function getStoredLanguage() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (supported.includes(v)) return v;
  } catch {}
  return "en";
}

export function t(lang, key) {
  return translations[lang]?.[key] || translations.en[key] || key;
}
