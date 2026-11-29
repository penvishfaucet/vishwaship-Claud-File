/**
 * Step-by-step "how to connect" guides for every order channel.
 * Used by the portal Integrate panels, the public /connect-your-store/ page and the animated video player.
 * Each step names the app the customer is in, the menu path, and the exact button to click.
 * `hi` is a short Hindi line shown (and optionally spoken) under the video.
 */
export type GuideStep = {
  app: string;          // window title in the video, e.g. "Shopify admin"
  path?: string[];      // menu path shown as breadcrumb
  title: string;        // what to do (English)
  detail?: string;      // extra help
  click?: string;       // the button/link to click, highlighted in the video
  fields?: string[];    // values to copy or fill
  hi: string;           // Hindi caption
};
export type ChannelGuide = {
  key: "shopify" | "woocommerce" | "cscart" | "opencart" | "amazon" | "flipkart" | "meesho" | "custom";
  name: string;
  time: string;
  intro: string;
  needs: string[];
  methods: Array<{ name: string; note?: string; steps: GuideStep[] }>;
};

const V = "Vishwaship";
const openChannel = (name: string): GuideStep => ({
  app: V, path: ["Integrations", "Order Channels"], title: `Open Order Channels and click Integrate on the ${name} card`,
  detail: "Log in to Vishwaship, open Integrations in the left menu, then Order Channels.", click: "Integrate →",
  hi: `Vishwaship में Integrations → Order Channels खोलें और ${name} पर Integrate दबाएँ।`,
});
const finish = (name: string): GuideStep[] => [
  { app: V, path: ["Integrations", "Order Channels"], title: "Choose the pickup address and click Test & connect", detail: "We check the details with " + name + " before saving. A green Active label appears in the Connected channels table.", click: "Test & connect", hi: "पिकअप एड्रेस चुनें और Test & connect दबाएँ। टेबल में Active दिखेगा।" },
  { app: V, path: ["Order Channels", "Connected channels"], title: "Open the row (round arrow) and turn on Auto-sync every 15 min", detail: "Click Sync orders now once to bring in today’s orders straight away.", click: "Sync orders now", hi: "राउंड एरो दबाकर Auto-sync चालू करें और एक बार Sync orders now दबाएँ।" },
  { app: V, path: ["Orders", "New"], title: "Your orders are in Orders → New — book a courier as usual", detail: "Check the weight and box size, pick a courier and print the label.", click: "Ship Now", hi: "ऑर्डर Orders → New में आ जाएँगे — वज़न देखें, कूरियर चुनें और लेबल प्रिंट करें।" },
];

export const CHANNEL_GUIDES: ChannelGuide[] = [
  {
    key: "shopify", name: "Shopify", time: "About 5 minutes",
    intro: "Connect your Shopify store once. New paid and COD orders come into Vishwaship automatically, and after booking the AWB and tracking link go back to Shopify and your buyer gets the shipping email.",
    needs: ["Shopify store owner (or staff with app permission) login", "Your store’s .myshopify.com address — Shopify admin → Settings → Domains"],
    methods: [
      {
        name: "New stores (Dev Dashboard app)", note: "Shopify stopped new admin-made custom apps on 1 January 2026, so new connections use a Client ID and Client secret.",
        steps: [
          { app: "Shopify admin", path: ["Settings", "Apps", "Develop apps"], title: "In Shopify admin open Settings → Apps → Develop apps", detail: "Click the link to build apps in the Dev Dashboard.", click: "Build apps in Dev Dashboard", hi: "Shopify admin में Settings → Apps → Develop apps खोलें और Dev Dashboard पर जाएँ।" },
          { app: "Shopify Dev Dashboard", path: ["Apps"], title: "Create a new app named “Vishwaship”", click: "Create app", fields: ["App name: Vishwaship"], hi: "Create app दबाएँ और नाम Vishwaship रखें।" },
          { app: "Shopify Dev Dashboard", path: ["Vishwaship", "Versions"], title: "Add the Admin API access scopes and release the version", fields: ["read_orders", "read_merchant_managed_fulfillment_orders", "write_merchant_managed_fulfillment_orders"], click: "Release", hi: "ये तीन scopes जोड़ें: read_orders, read/write merchant managed fulfillment orders, फिर Release करें।" },
          { app: "Shopify Dev Dashboard", path: ["Vishwaship", "Home"], title: "Install the app on your store", click: "Install app", hi: "Install app दबाकर इसे अपने स्टोर पर इंस्टॉल करें।" },
          { app: "Shopify Dev Dashboard", path: ["Vishwaship", "Settings"], title: "Copy the Client ID and Client secret", fields: ["Client ID", "Client secret"], click: "Copy", hi: "Settings में Client ID और Client secret कॉपी करें।" },
          openChannel("Shopify"),
          { app: V, path: ["Order Channels", "Integrate Shopify"], title: "Paste the store address, Client ID and Client secret", fields: ["yourstore.myshopify.com", "Client ID", "Client secret"], hi: "स्टोर एड्रेस (.myshopify.com), Client ID और Client secret पेस्ट करें।" },
          ...finish("Shopify"),
        ],
      },
      {
        name: "Older stores (app made in Shopify admin before 2026)",
        steps: [
          { app: "Shopify admin", path: ["Settings", "Apps", "Develop apps"], title: "Open your existing custom app", detail: "It must have the same three Admin API scopes as above.", click: "Your app", hi: "Develop apps में अपना पुराना custom app खोलें।" },
          { app: "Shopify admin", path: ["Your app", "API credentials"], title: "Copy the Admin API access token (starts with shpat_)", fields: ["shpat_…"], click: "Reveal token once", hi: "API credentials में shpat_ से शुरू होने वाला टोकन कॉपी करें।" },
          openChannel("Shopify"),
          { app: V, path: ["Order Channels", "Integrate Shopify"], title: "Paste the store address and the shpat_ token", fields: ["yourstore.myshopify.com", "shpat_…"], hi: "स्टोर एड्रेस और shpat_ टोकन पेस्ट करें।" },
          ...finish("Shopify"),
        ],
      },
    ],
  },
  {
    key: "woocommerce", name: "WooCommerce", time: "About 3 minutes",
    intro: "Orders in Processing (and On hold) come into Vishwaship automatically. After booking we add a tracking note for your buyer and mark the order Completed.",
    needs: ["WordPress admin login", "Your website must open with https://"],
    methods: [{
      name: "REST API key",
      steps: [
        { app: "WordPress admin", path: ["WooCommerce", "Settings", "Advanced", "REST API"], title: "Open WooCommerce → Settings → Advanced → REST API", click: "Add key", hi: "WordPress में WooCommerce → Settings → Advanced → REST API खोलें और Add key दबाएँ।" },
        { app: "WordPress admin", path: ["REST API", "Key details"], title: "Description “Vishwaship”, your admin user, Permissions Read/Write", fields: ["Description: Vishwaship", "Permissions: Read/Write"], click: "Generate API key", hi: "Description में Vishwaship लिखें, Permissions Read/Write चुनें, Generate API key दबाएँ।" },
        { app: "WordPress admin", path: ["REST API", "Key details"], title: "Copy the Consumer key and Consumer secret (shown only once)", fields: ["ck_…", "cs_…"], click: "Copy", hi: "Consumer key (ck_) और Consumer secret (cs_) कॉपी करें — ये सिर्फ़ एक बार दिखते हैं।" },
        openChannel("WooCommerce"),
        { app: V, path: ["Order Channels", "Integrate WooCommerce"], title: "Paste your website address, Consumer key and Consumer secret", fields: ["https://yourstore.in", "ck_…", "cs_…"], hi: "वेबसाइट एड्रेस, Consumer key और secret पेस्ट करें।" },
        ...finish("WooCommerce"),
      ],
    }],
  },
  {
    key: "cscart", name: "CS-Cart", time: "About 3 minutes",
    intro: "Open and Processed orders come into Vishwaship automatically. After booking the order is marked Complete with the courier, AWB and tracking link.",
    needs: ["CS-Cart administrator login", "Your store must open with https://"],
    methods: [{
      name: "Admin API key",
      steps: [
        { app: "CS-Cart admin", path: ["Customers", "Administrators"], title: "Open Customers → Administrators and click your admin account", click: "Your admin", hi: "CS-Cart में Customers → Administrators खोलें और अपना admin खोलें।" },
        { app: "CS-Cart admin", path: ["Administrator", "API access"], title: "On the API access tab tick “Yes, allow this user to use the API”", click: "Save", hi: "API access टैब में Yes, allow… पर टिक करें और Save करें।" },
        { app: "CS-Cart admin", path: ["Administrator", "API access"], title: "Copy the API key and note this admin’s email", fields: ["Admin email", "API key"], click: "Copy", hi: "API key कॉपी करें और इसी admin का ईमेल नोट करें।" },
        openChannel("CSCart"),
        { app: V, path: ["Order Channels", "Integrate CSCart"], title: "Paste the store address, admin email and API key", fields: ["https://yourstore.in", "admin@yourstore.in", "API key"], hi: "स्टोर एड्रेस, admin ईमेल और API key पेस्ट करें।" },
        ...finish("CS-Cart"),
      ],
    }],
  },
  {
    key: "opencart", name: "OpenCart", time: "About 5 minutes",
    intro: "OpenCart has no built-in order API that outside apps can read, so use bulk upload — or ask your developer to send orders to our API automatically.",
    needs: ["Your OpenCart orders (Sales → Orders)"],
    methods: [
      {
        name: "Bulk upload",
        steps: [
          { app: V, path: ["Orders", "Bulk upload"], title: "Open Orders → Bulk upload and download the template", click: "Download template", hi: "Vishwaship में Orders → Bulk upload खोलें और template डाउनलोड करें।" },
          { app: "OpenCart admin", path: ["Sales", "Orders"], title: "Copy each new order into the template: name, phone, address, PIN, product, price, weight", fields: ["consignee_name", "consignee_mobile", "pincode", "weight_kg_per_box"], hi: "OpenCart के हर नए ऑर्डर की जानकारी template में भरें।" },
          { app: V, path: ["Orders", "Bulk upload"], title: "Upload the file, check the preview, then import", click: "Import", hi: "फ़ाइल अपलोड करें, preview देखें और Import दबाएँ।" },
          { app: V, path: ["Orders", "New"], title: "Book couriers in Orders → New, then add the AWB to the order in OpenCart", click: "Ship Now", hi: "Orders → New में कूरियर बुक करें और AWB OpenCart ऑर्डर में डालें।" },
        ],
      },
      {
        name: "Automatic (your developer)",
        steps: [
          { app: V, path: ["Integrations", "API"], title: "Create an API key", click: "Create API key", hi: "Integrations → API में API key बनाएँ।" },
          { app: "Your developer", title: "Your developer adds an OpenCart event that sends each new order to /api/v1/orders", detail: "Status updates come back by webhook so the order can be updated in OpenCart.", hi: "डेवलपर OpenCart में ऐसा event जोड़े जो हर नया ऑर्डर हमारे API पर भेजे।" },
        ],
      },
    ],
  },
  {
    key: "amazon", name: "Amazon", time: "2 minutes (upload) · 15 minutes (automatic)",
    intro: "Only Self Ship orders can be shipped with Vishwaship — Easy Ship and FBA orders are picked up by Amazon. Start with the report upload today; switch to automatic when your API app is approved.",
    needs: ["Amazon Seller Central (India) login", "Self Ship enabled for your listings"],
    methods: [
      {
        name: "Upload the Unshipped Orders report (no setup)",
        steps: [
          { app: "Amazon Seller Central", path: ["Orders", "Order Reports"], title: "Open Orders → Order Reports → Unshipped Orders", click: "Request Report", hi: "Seller Central में Orders → Order Reports → Unshipped Orders खोलें और Request Report दबाएँ।" },
          { app: "Amazon Seller Central", path: ["Order Reports", "Unshipped Orders"], title: "When the report is ready, download it (.txt file)", click: "Download", hi: "रिपोर्ट तैयार होने पर .txt फ़ाइल डाउनलोड करें।" },
          openChannel("Amazon"),
          { app: V, path: ["Integrate Amazon", "Upload orders"], title: "Choose the file and click Check file, then Add orders", click: "Add orders", hi: "फ़ाइल चुनें, Check file दबाएँ, फिर Add orders।" },
          { app: V, path: ["Orders", "New"], title: "Book the courier and print the label", click: "Ship Now", hi: "कूरियर बुक करें और लेबल प्रिंट करें।" },
          { app: "Amazon Seller Central", path: ["Orders", "Manage Orders"], title: "Confirm shipment: Carrier “Other”, our courier name and the AWB", fields: ["Carrier: Other", "Courier name", "AWB / Tracking ID"], click: "Confirm shipment", hi: "Manage Orders में Confirm shipment करें — Carrier Other, कूरियर का नाम और AWB डालें।" },
        ],
      },
      {
        name: "Automatic connection (Selling Partner API)",
        note: "One-time developer registration with Amazon; approval of the Direct-to-Consumer Shipping role can take a few days.",
        steps: [
          { app: "Amazon Seller Central", path: ["Apps and Services", "Develop Apps"], title: "Open Apps and Services → Develop Apps and complete the developer profile", click: "Proceed to Developer Profile", hi: "Apps and Services → Develop Apps में developer profile भरें (एक बार)।" },
          { app: "Amazon Seller Central", path: ["Develop Apps"], title: "Add a new app client: API type SP API, roles Inventory and Order Tracking + Direct-to-Consumer Shipping", fields: ["Inventory and Order Tracking", "Direct-to-Consumer Shipping"], click: "Add new app client", hi: "Add new app client — SP API चुनें और ये दो roles दें।" },
          { app: "Amazon Seller Central", path: ["Develop Apps", "LWA credentials"], title: "Copy the LWA Client ID and Client secret", fields: ["amzn1.application-oa2-client…", "Client secret"], click: "View", hi: "LWA credentials में Client ID और secret कॉपी करें।" },
          { app: "Amazon Seller Central", path: ["Develop Apps", "Authorize"], title: "Click Authorize app and copy the Refresh token (starts with Atzr|)", fields: ["Atzr|…"], click: "Authorize app", hi: "Authorize app दबाएँ और Atzr| से शुरू होने वाला Refresh token कॉपी करें।" },
          { app: "Amazon Seller Central", path: ["Settings", "Account Info", "Merchant Token"], title: "Copy your Seller ID (Merchant Token)", fields: ["A1B2C3…"], hi: "Settings → Account Info से Merchant Token (Seller ID) कॉपी करें।" },
          openChannel("Amazon"),
          { app: V, path: ["Order Channels", "Integrate Amazon"], title: "Paste Seller ID, Client ID, Client secret and Refresh token", hi: "Seller ID, Client ID, secret और Refresh token पेस्ट करें।" },
          ...finish("Amazon"),
        ],
      },
    ],
  },
  {
    key: "flipkart", name: "Flipkart", time: "About 5 minutes",
    intro: "Only orders Flipkart lets you Self Ship can be shipped with Vishwaship. With the API connection they come in automatically every 15 minutes.",
    needs: ["Flipkart Seller Hub login", "Self Ship enabled for your account by Flipkart"],
    methods: [
      {
        name: "Automatic connection (Seller API)",
        steps: [
          { app: "Flipkart Seller Hub", path: ["Manage Profile", "Developer Access"], title: "Open your profile menu → Manage Profile → Developer Access", click: "Create New Access", hi: "Seller Hub में Manage Profile → Developer Access खोलें और Create New Access दबाएँ।" },
          { app: "Flipkart Seller Hub", path: ["Developer Access", "New application"], title: "Choose “Self Access Application”, name it Vishwaship", fields: ["Self Access Application", "Name: Vishwaship"], click: "Create", hi: "Self Access Application चुनें, नाम Vishwaship रखें और Create करें।" },
          { app: "Flipkart Seller Hub", path: ["Developer Access"], title: "Copy the Application ID and Application Secret", fields: ["Application ID", "Application Secret"], click: "Copy", hi: "Application ID और Application Secret कॉपी करें।" },
          openChannel("Flipkart"),
          { app: V, path: ["Order Channels", "Integrate Flipkart"], title: "Paste the Application ID and Application Secret", fields: ["Application ID", "Application Secret"], hi: "Application ID और Secret पेस्ट करें।" },
          ...finish("Flipkart").slice(0, 3),
          { app: "Flipkart Seller Hub", path: ["Orders", "Self Ship"], title: "After booking, mark the shipment dispatched with the courier name and AWB", fields: ["Courier name", "AWB / Tracking ID"], click: "Mark dispatched", hi: "बुकिंग के बाद Seller Hub में Self Ship ऑर्डर को कूरियर और AWB के साथ dispatched मार्क करें।" },
        ],
      },
      {
        name: "Upload the orders sheet",
        steps: [
          { app: "Flipkart Seller Hub", path: ["Orders", "Active Orders"], title: "Download your Self Ship orders (CSV / Excel)", click: "Download", hi: "Active Orders से Self Ship ऑर्डर की शीट डाउनलोड करें।" },
          openChannel("Flipkart"),
          { app: V, path: ["Integrate Flipkart", "Upload orders"], title: "Choose the file, Check file, then Add orders", click: "Add orders", hi: "फ़ाइल चुनें, Check file दबाएँ, फिर Add orders।" },
        ],
      },
    ],
  },
  {
    key: "meesho", name: "Meesho", time: "About 2 minutes",
    intro: "Meesho normally ships orders with its own courier. Use this only for orders Meesho allows you to ship yourself. Meesho has no public API, so orders come in by file upload.",
    needs: ["Meesho Supplier Panel login"],
    methods: [{
      name: "Upload the order sheet",
      steps: [
        { app: "Meesho Supplier Panel", path: ["Orders", "Pending"], title: "Open Orders and download the order sheet", click: "Download", hi: "Supplier Panel में Orders खोलें और ऑर्डर शीट डाउनलोड करें।" },
        openChannel("Meesho"),
        { app: V, path: ["Integrate Meesho", "Upload orders"], title: "Choose the file, Check file, then Add orders", detail: "City and state are filled from the PIN code if the sheet doesn’t have them. Orders with no phone number are shown in red to fix.", click: "Add orders", hi: "फ़ाइल चुनें, Check file और फिर Add orders दबाएँ।" },
        { app: V, path: ["Orders", "New"], title: "Book the courier, then update courier and AWB in the Supplier Panel", click: "Ship Now", hi: "कूरियर बुक करें और Supplier Panel में कूरियर व AWB अपडेट करें।" },
      ],
    }],
  },
  {
    key: "custom", name: "Custom website / API", time: "Developer: about 1 hour",
    intro: "Any website or app can send orders to Vishwaship and receive shipment status by webhook.",
    needs: ["A developer for your website"],
    methods: [{
      name: "API key + webhooks",
      steps: [
        { app: V, path: ["Integrations", "API"], title: "Create an API key and copy it", click: "Create API key", hi: "Integrations → API में API key बनाएँ और कॉपी करें।" },
        { app: V, path: ["Integrations", "API", "Webhooks"], title: "Add your website’s webhook URL for status updates", click: "Add webhook", hi: "स्टेटस अपडेट के लिए अपनी वेबसाइट का webhook URL जोड़ें।" },
        { app: "Your developer", title: "Send each new order to POST /api/v1/orders with the API key", hi: "डेवलपर हर नया ऑर्डर POST /api/v1/orders पर API key के साथ भेजे।" },
      ],
    }],
  },
];

export const guideFor = (k: string) => CHANNEL_GUIDES.find((g) => g.key === k);
