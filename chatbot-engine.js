/* An Tin Pharma — Client-side Product Consultation Engine
 * Strictly grounded in live catalogue data (catalogue.js + overlay),
 * product-groups.js, and product-departments.js.
 * Never fabricates indications, active ingredients, dosages, stock counts, or prices.
 */
(() => {
  const MAX_RESULTS_PER_PAGE = 5;

  function stripAccents(str = '') {
    return String(str)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D');
  }

  function normalizeText(str = '') {
    return stripAccents(String(str || ''))
      .toLowerCase()
      .replace(/(\d+)\s*,\s*(\d+)/g, '$1.$2')
      .replace(/(\d+(?:\.\d+)?)\s*(mg|mcg|ug|ml|gr|g|iu|ui|%)\b/g, '$1$2')
      .replace(/[^a-z0-9%.+/\-\s]/g, ' ')
      .replace(/[\/\-+]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function compactText(str = '') {
    return stripAccents(String(str || ''))
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '');
  }

  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function hasPhrase(normalizedText, phrase) {
    if (!normalizedText || !phrase) return false;
    const p = normalizeText(phrase);
    if (!p) return false;
    return new RegExp(`(?:^|\\s)${escapeRegExp(p)}(?:$|\\s)`).test(normalizedText);
  }

  function hasWordPrefix(normalizedText, prefix) {
    if (!normalizedText || !prefix) return false;
    return new RegExp(`(?:^|\\s)${escapeRegExp(prefix)}`).test(normalizedText);
  }

  const STOP_WORDS = new Set([
    'toi', 'minh', 'em', 'anh', 'chi', 'co', 'chu', 'ban', 'shop', 'ad', 'admin', 'bot', 'oi', 'a', 'nha', 'nhe', 'giup',
    'can', 'muon', 'tim', 'kiem', 'mua', 'hoi', 'xem', 'cho', 'tu', 'van', 'goi', 'y', 'ke', 'liet', 'danh', 'sach',
    'san', 'pham', 'thuoc', 'loai', 'nao', 'gi', 'khong', 'ko', 'k', 'kh', 'dc', 'duoc', 'vay', 'nhi',
    'la', 'cua', 've', 'bi', 'dang', 'hay', 'nen', 'dung', 'uong', 'boi', 'xit', 'nho', 'vien', 'hop', 'chai', 'goi', 'tuyp',
    'voi', 'va', 'hoac', 'thi', 'ma', 'trong', 'tai', 'o', 'hien', 'nay', 'tot', 'nhat', 'hieu', 'qua', 'nhanh',
    'xin', 'vui', 'long', 'lam', 'on', 'them', 'nua', 'tat', 'ca', 'cac', 'nhung', 'mot', 'so', 'vai',
    'nguoi', 'lon', 'ben', 'an', 'tin', 'pharma', 'bao', 'nhieu', 'tien', 'gia', 'sao',
    'hang', 'thuong', 'hieu', 'cong', 'ty', 'cty', 'nha', 'sx', 'xuat', 'khoa', 'nhom', 'muc', 'loc', 'tri', 'chua', 'benh',
    'con', 'tuoi', 'thang', 'cach', 'the',
  ]);

  // Short 2-letter accent-stripped tokens that frequently collide in Vietnamese text
  const AMBIGUOUS_SHORT_TOKENS = new Set([
    'ho', 'da', 'di', 'ra', 'so', 'bo', 'de', 'vi', 'do', 'cu', 'ba', 'me', 'be', 'ke', 'tu', 'lo', 'no', 'ta', 'ha', 'na', 'si', 'my', 'te', 'co', 'ma',
  ]);

  // Generic words that must never trigger single-token brand matching
  const GENERIC_BRAND_WORDS = new Set([
    'pharma', 'duoc', 'pham', 'group', 'care', 'medical', 'health', 'viet', 'nam', 'han', 'quoc', 'duc', 'phap', 'nhat',
    'khoa', 'lieu', 'trung', 'uong', 'cong', 'tnhh', 'phan', 'sinh', 'thao', 'nhien', 'plus', 'gold', 'kids', 'baby',
    'soft', 'skin', 'life', 'labs', 'global', 'hanoi', 'saigon', 'nang', 'nha', 'trang', 'binh', 'dinh', 'vinh', 'phuc',
    'long', 'duong', 'giang', 'intershop', 'east', 'midlands',
  ]);

  // Vietnamese/English pharmaceutical spelling variants & active-ingredient aliases.
  // Used ONLY to match against actual catalogue active/name/indication text.
  const TERM_SYNONYMS = {
    paracetamol: ['acetaminophen', 'hapacol', 'efferalgan', 'panadol', 'acemol'],
    acetaminophen: ['paracetamol'],
    amoxicillin: ['amoxicilin', 'amoxycilin', 'augmentin', 'klamentin', 'ofmantine', 'ospamox'],
    amoxicilin: ['amoxicillin', 'amoxycilin'],
    amoxycilin: ['amoxicillin', 'amoxicilin'],
    omeprazole: ['omeprazol', 'helinzole'],
    omeprazol: ['omeprazole'],
    esomeprazole: ['esomeprazol', 'nexium'],
    esomeprazol: ['esomeprazole'],
    pantoprazole: ['pantoprazol'],
    lansoprazole: ['lansoprazol'],
    rabeprazole: ['rabeprazol'],
    amlodipine: ['amlodipin'],
    amlodipin: ['amlodipine'],
    losartan: ['losartan'],
    nifedipine: ['nifedipin'],
    nifedipin: ['nifedipine'],
    metformin: ['glucophage', 'glucofine'],
    rosuvastatin: ['crestor'],
    atorvastatin: ['lipitor'],
    simvastatin: ['simvastatin'],
    fenofibrate: ['fenofibrat'],
    fenofibrat: ['fenofibrate'],
    clopidogrel: ['plavix'],
    aspirin: ['acid acetylsalicylic'],
    cefixime: ['cefixim'],
    cefixim: ['cefixime'],
    cefuroxime: ['cefuroxim'],
    cefuroxim: ['cefuroxime'],
    cephalexin: ['cefalexin'],
    cefalexin: ['cephalexin'],
    azithromycin: ['azitromycin'],
    ciprofloxacin: ['cipro'],
    levofloxacin: ['levofloxacin'],
    metronidazole: ['metronidazol'],
    metronidazol: ['metronidazole'],
    clotrimazole: ['clotrimazol', 'candid'],
    clotrimazol: ['clotrimazole'],
    ketoconazole: ['ketoconazol'],
    fluconazole: ['fluconazol'],
    methylprednisolone: ['methylprednisolon', 'medrol'],
    prednisolone: ['prednisolon', 'prednison'],
    prednison: ['prednisolone', 'prednisolon'],
    cetirizine: ['cetirizin'],
    cetirizin: ['cetirizine'],
    levocetirizine: ['levocetirizin'],
    loratadine: ['loratadin'],
    loratadin: ['loratadine'],
    desloratadine: ['desloratadin'],
    fexofenadine: ['fexofenadin'],
    fexofenadin: ['fexofenadine'],
    chlorpheniramine: ['clorpheniramin'],
    clorpheniramin: ['chlorpheniramine'],
    dextromethorphan: ['dextromethorphan'],
    acetylcysteine: ['acetylcystein'],
    acetylcystein: ['acetylcysteine'],
    bromhexine: ['bromhexin'],
    bromhexin: ['bromhexine'],
    ambroxol: ['ambroxol'],
    domperidone: ['domperidon', 'motilium'],
    domperidon: ['domperidone'],
    trimebutine: ['trimebutin'],
    trimebutin: ['trimebutine'],
    loperamide: ['loperamid'],
    loperamid: ['loperamide'],
    simethicone: ['simethicon'],
    simethicon: ['simethicone'],
    berberine: ['berberin'],
    berberin: ['berberine'],
    diosmectite: ['smecta', 'diosmectit'],
    chymotrypsin: ['alphachymotrypsin', 'alpha choay', 'alphadhg'],
    ibuprofen: ['ibuprofen'],
    diclofenac: ['diclofenac', 'voltaren'],
    meloxicam: ['meloxicam', 'mobic'],
    celecoxib: ['celecoxib'],
    piroxicam: ['piroxicam'],
    tolperisone: ['tolperison', 'mydocalm'],
    tolperison: ['tolperisone'],
    gabapentin: ['gabapentin', 'gabahasan'],
    pregabalin: ['pregabalin'],
    cinnarizine: ['cinnarizin'],
    cinnarizin: ['cinnarizine'],
    betahistine: ['betahistin'],
    piracetam: ['piracetam'],
    canxi: ['calci', 'calcium'],
    calci: ['canxi', 'calcium'],
    calcium: ['canxi', 'calci'],
    sat: ['iron', 'fer', 'saferon'],
    kem: ['zinc'],
    zinc: ['kem'],
    magie: ['magnesi', 'magnesium'],
    magnesi: ['magie', 'magnesium'],
    corticoid: ['corticosteroid', 'betamethason', 'fluocinolon', 'hydrocortison', 'dexamethason', 'prednison', 'methylprednisolon'],
    probiotic: ['vi sinh', 'bacillus', 'saccharomyces', 'lactobacillus'],
  };

  // Curated symptom/topic rules mapped strictly to reviewed product groups
  // and unambiguous multi-word / domain keywords (never bare ambiguous words like "ho" or "mat").
  const TOPIC_RULES = [
    {
      id: 'stomach',
      label: 'Dạ dày, trào ngược, tiêu hóa trên',
      phrases: [
        'dau da day', 'da day', 'bao tu', 'dau bao tu', 'trao nguoc', 'gerd', 'o chua', 'o nong',
        'loet da day', 'loet ta trang', 'viem da day', 'h pylori', 'tang acid', 'du acid',
        'kho tieu', 'day hoi', 'chuong bung', 'an khong tieu', 'tieu hoa kem',
      ],
      groups: ['digestive', 'support-digestive'],
      keywords: ['da day', 'trao nguoc', 'loet ta trang', 'tang acid', 'day hoi', 'kho tieu', 'chuong bung'],
    },
    {
      id: 'intestinal',
      label: 'Tiêu chảy, táo bón, men vi sinh',
      phrases: [
        'tieu chay', 'di ngoai', 'dau bung di ngoai', 'phan song', 'roi loan tieu hoa',
        'tao bon', 'men vi sinh', 'loi khuan', 'bu nuoc', 'oresol', 'viem ruot', 'co that ruot', 'non mua', 'buon non',
      ],
      groups: ['intestinal', 'probiotic-medicines', 'motility', 'support-digestive'],
      keywords: ['tieu chay', 'tao bon', 'roi loan tieu hoa', 'vi sinh', 'loi khuan', 'phan song', 'viem ruot', 'buon non'],
    },
    {
      id: 'haemorrhoids',
      label: 'Trĩ',
      phrases: ['benh tri', 'tri noi', 'tri ngoai'],
      rawAccentRegex: /(?:^|[^\p{L}])trĩ(?=$|[^\p{L}])/iu,
      groups: ['haemorrhoids', 'veins'],
      keywords: ['suy tinh mach', 'benh tri'],
    },
    {
      id: 'liver',
      label: 'Gan, mật',
      phrases: ['mat gan', 'bo gan', 'giai doc gan', 'chuc nang gan', 'viem gan', 'men gan', 'gan nhiem mo', 'gan mat'],
      groups: ['liver', 'support-liver'],
      keywords: ['chuc nang gan', 'viem gan', 'bao ve gan', 'actiso', 'silymarin'],
    },
    {
      id: 'pain_fever',
      label: 'Giảm đau, hạ sốt',
      phrases: [
        'ha sot', 'bi sot', 'sot cao', 'giam dau', 'dau dau', 'nhuc dau', 'dau nua dau',
        'dau bung kinh', 'dau rang', 'nsaid', 'khang viem giam dau', 'mieng dan ha sot',
      ],
      groups: ['pain', 'cooling'],
      keywords: ['ha sot', 'giam dau', 'dau dau', 'paracetamol', 'ibuprofen', 'dau bung kinh'],
    },
    {
      id: 'joints_topical',
      label: 'Cơ, xương, khớp & giảm đau dùng ngoài',
      phrases: [
        'xuong khop', 'co xuong khop', 'dau khop', 'viem khop', 'thoai hoa khop', 'dau lung',
        'dau vai gay', 'dau moi co', 'dau co', 'bong gan', 'bam tim', 'cang co', 'co cung co',
        'gian co', 'cao dan', 'dau xoa', 'gel giam dau', 'chan thuong', 'phu ne', 'sung bam',
      ],
      groups: ['joints', 'support-joints', 'topical-pain', 'anti-oedema'],
      keywords: ['dau khop', 'viem khop', 'dau co', 'dau lung', 'bong gan', 'bam tim', 'thoai hoa khop', 'phu ne', 'co cung co'],
    },
    {
      id: 'respiratory_cough',
      label: 'Ho, đờm, đau họng, cảm lạnh',
      phrases: [
        'tri ho', 'bi ho', 'ho khan', 'ho co dom', 'ho dom', 'long dom', 'tieu dom', 'thuoc ho', 'siro ho', 'ngam ho', 'keo ngam ho',
        'dau hong', 'viem hong', 'rat hong', 'khan tieng', 'ho dau hong',
        'cam cum', 'cam lanh', 'hat hoi', 'so mui', 'nghet mui', 'viem xoang', 'xoang',
        'xit mui', 'rua mui', 'nuoc muoi sinh ly', 'hen suyen', 'hen phe quan', 'viem phe quan',
      ],
      groups: ['respiratory', 'ent-local', 'support-respiratory', 'nasal-care', 'asthma'],
      keywords: ['ho khan', 'long dom', 'tieu dom', 'chua ho', 'giam ho', 'diu ho', 'dau hong', 'rat hong', 'nghet mui', 'so mui', 'viem xoang', 'phe quan'],
    },
    {
      id: 'allergy',
      label: 'Dị ứng, mề đay, kháng histamin',
      phrases: [
        'di ung', 'me day', 'noi me day', 'man ngua', 'ngua da', 'viem mui di ung',
        'khang histamin', 'chong di ung', 'di ung thoi tiet',
      ],
      groups: ['allergy'],
      keywords: ['di ung', 'me day', 'viem mui di ung', 'man ngua', 'histamin'],
    },
    {
      id: 'acne_scar',
      label: 'Mụn trứng cá, thâm, sẹo',
      phrases: [
        'tri mun', 'bi mun', 'mun trung ca', 'mun viem', 'cham soc da mun', 'da mun', 'tham mun', 'mun',
        'tri seo', 'mo seo', 'seo loi', 'seo tham', 'gel tri seo', 'gel silicone', 'seo',
      ],
      groups: ['acne-medicines', 'acne-scar', 'scar-device'],
      keywords: ['mun trung ca', 'da mun', 'mo seo', 'giam tham seo', 'adapalene', 'clindamycin'],
    },
    {
      id: 'skin_fungus',
      label: 'Viêm da, nấm da, chàm',
      phrases: [
        'viem da', 'viem da co dia', 'cham', 'eczema', 'vay nen', 'nam da', 'tri nam',
        'hac lao', 'lang ben', 'nam ke', 'nam mong', 'ham da', 'ham ta', 'con trung dot', 'muoi dot',
      ],
      groups: ['skin', 'antifungal-skin', 'baby-care'],
      keywords: ['viem da', 'nhiem nam', 'vay nen', 'ham da', 'clotrimazol'],
    },
    {
      id: 'skincare',
      label: 'Làm sạch da, dưỡng ẩm, chống nắng',
      phrases: [
        'sua rua mat', 'rua mat', 'tay trang', 'duong am', 'kem duong am', 'da kho', 'da nhay cam',
        'chong nang', 'kem chong nang', 'duong da', 'dau goi', 'sua tam', 'chong muoi',
      ],
      groups: ['face-cleanser', 'moisturiser', 'sun-care', 'body-hair', 'repellent'],
      keywords: ['sua rua mat', 'duong am', 'chong nang', 'da nhay cam', 'lam sach da'],
    },
    {
      id: 'eyes',
      label: 'Mắt, nhỏ mắt, khô mỏi mắt',
      phrases: [
        'nho mat', 'thuoc nho mat', 'kho mat', 'moi mat', 'do mat', 'dau mat', 'ngua mat',
        'nuoc mat nhan tao', 'cham soc mat', 'viem ket mac', 'duong mat',
      ],
      groups: ['eyes', 'eye-care'],
      keywords: ['nho mat', 'kho mat', 'moi mat', 'nuoc mat', 'kich ung mat', 'nhiem khuan mat'],
    },
    {
      id: 'cardio',
      label: 'Tim mạch, huyết áp, mỡ máu',
      phrases: [
        'huyet ap', 'tang huyet ap', 'cao huyet ap', 'ha huyet ap', 'tim mach', 'dau that nguc',
        'suy tim', 'mo mau', 'cholesterol', 'roi loan lipid', 'chong dong', 'huyet khoi', 'suy tinh mach', 'gian tinh mach',
      ],
      groups: ['cardio', 'lipids', 'antithrombotic', 'veins', 'support-cardio'],
      keywords: ['huyet ap', 'dau that nguc', 'suy tim', 'lipid mau', 'cholesterol', 'tinh mach', 'huyet khoi'],
    },
    {
      id: 'diabetes',
      label: 'Đái tháo đường (tiểu đường)',
      phrases: ['tieu duong', 'dai thao duong', 'duong huyet', 'ha duong huyet'],
      groups: ['diabetes'],
      keywords: ['dai thao duong', 'duong huyet', 'metformin'],
    },
    {
      id: 'neuro',
      label: 'Thần kinh, tiền đình, chóng mặt, trí nhớ',
      phrases: [
        'bo nao', 'duong nao', 'hoat huyet', 'tuan hoan nao', 'tri nho', 'suy giam tri nho',
        'tien dinh', 'roi loan tien dinh', 'chong mat', 'hoa mat', 'say tau xe', 'say xe',
        'dau than kinh', 'dau day than kinh', 'mat ngu', 'lo au', 'cang thang', 'tram cam',
      ],
      groups: ['nerves', 'support-nerves', 'dizziness', 'psychiatry'],
      keywords: ['tuan hoan nao', 'tien dinh', 'chong mat', 'say tau xe', 'tri nho', 'dau than kinh', 'lo au'],
    },
    {
      id: 'antibiotic',
      label: 'Kháng sinh, nhiễm khuẩn',
      phrases: ['khang sinh', 'nhiem khuan', 'khang virus', 'viem tai giua', 'viem duong tiet nieu'],
      groups: ['antimicrobial', 'antiviral'],
      keywords: ['nhiem khuan', 'vi khuan nhay cam', 'khang virus'],
    },
    {
      id: 'parasite',
      label: 'Tẩy giun, sán',
      phrases: ['tay giun', 'xo giun', 'nhiem giun', 'giun san', 'thuoc giun', 'tri san'],
      groups: ['antiparasitic'],
      keywords: ['nhiem giun', 'nhiem san', 'mebendazol', 'albendazol', 'praziquantel'],
    },
    {
      id: 'vitamins_blood',
      label: 'Vitamin, khoáng chất, sắt, canxi, đề kháng',
      phrases: [
        'vitamin', 'khoang chat', 'bo sung canxi', 'bo sung sat', 'thieu mau', 'bo mau',
        'tang de khang', 'de khang', 'mien dich', 'bo sung kem', 'omega', 'vitamin c',
        'vitamin d', 'vitamin d3', 'vitamin b', 'vitamin e', 'loang xuong', 'an ngon',
      ],
      groups: ['med-vitamins', 'supp-vitamins', 'blood', 'support-blood', 'support-immunity'],
      keywords: ['vitamin', 'thieu canxi', 'thieu sat', 'thieu mau', 'de khang', 'mien dich', 'loang xuong'],
    },
    {
      id: 'dental',
      label: 'Răng miệng',
      phrases: ['rang mieng', 'nhiem khuan rang', 'suc mieng', 'nuoc suc mieng', 'hoi mieng', 'nhiet mieng', 'gac ra luoi', 'ra luoi'],
      groups: ['dental', 'oral-care', 'oral-devices'],
      keywords: ['rang mieng', 'khoang mieng', 'suc mieng', 'hoi mieng', 'ra luoi'],
    },
    {
      id: 'urology_gyn',
      label: 'Phụ khoa, tiết niệu, sinh lý',
      phrases: [
        'phu khoa', 'viem am dao', 'vung kin', 'dung dich ve sinh phu nu', 'dung dich ve sinh', 've sinh phu nu',
        'que thu thai', 'thu thai', 'tiet nieu', 'viem duong tieu', 'tieu buot',
        'sinh ly nam', 'roi loan cuong', 'bao cao su',
      ],
      groups: ['gynaecology', 'intimate-care', 'tests', 'urinary', 'hormones', 'support-vitality', 'sexual-health'],
      keywords: ['phu khoa', 'vung kin', 'tiet nieu', 'thu thai', 'tranh thai'],
    },
    {
      id: 'first_aid',
      label: 'Băng gạc, sát khuẩn, vật tư y tế',
      phrases: ['bang ca nhan', 'bang gac', 'bang keo', 'vet thuong', 'tray xuoc', 'vat tu y te', 'dau gio', 'tinh dau'],
      groups: ['dressings', 'balms'],
      keywords: ['bang ca nhan', 'bang dinh', 'vet thuong', 'tray xuoc', 'tinh dau'],
    },
  ];

  const CATEGORY_ALIASES = [
    { label: 'Thuốc không kê đơn', phrases: ['thuoc khong ke don', 'khong ke don', 'otc'] },
    { label: 'Thuốc kê đơn', phrases: ['thuoc ke don', 'ke don', 'thuoc rx', 'rx', 'theo don'] },
    { label: 'Thực phẩm chức năng', phrases: ['thuc pham chuc nang', 'tpcn', 'thuc pham bao ve suc khoe', 'tpbvsk', 'thuc pham bo sung'] },
    { label: 'Dược mỹ phẩm', phrases: ['duoc my pham', 'my pham'] },
    { label: 'Thiết bị và vật tư y tế', phrases: ['thiet bi va vat tu y te', 'thiet bi y te', 'vat tu y te', 'dung cu y te'] },
    { label: 'Hàng tiêu dùng', phrases: ['hang tieu dung'] },
  ];

  const DEPARTMENT_ALIASES = [
    { id: 'paediatrics', phrases: ['khoa nhi', 'tre em', 'em be', 'cho be', 'tre nho', 'nhi khoa', 'nhi dong'] },
    { id: 'obgyn', phrases: ['san phu khoa', 'khoa san', 'phu khoa'] },
    { id: 'ent', phrases: ['khoa tai mui hong', 'tai mui hong', 'tmh'] },
    { id: 'respiratory', phrases: ['khoa ho hap', 'ho hap'] },
    { id: 'dermatology', phrases: ['khoa da lieu', 'da lieu'] },
    { id: 'musculoskeletal', phrases: ['khoa co xuong khop', 'co xuong khop', 'xuong khop'] },
    { id: 'neurology', phrases: ['khoa than kinh', 'than kinh'] },
    { id: 'psychiatry', phrases: ['khoa tam than', 'tam than'] },
    { id: 'ophthalmology', phrases: ['khoa mat', 'nhan khoa'] },
    { id: 'cardiology', phrases: ['khoa tim mach', 'tim mach'] },
    { id: 'gastroenterology', phrases: ['tieu hoa gan mat', 'khoa tieu hoa', 'tieu hoa'] },
    { id: 'endocrinology', phrases: ['noi tiet dai thao duong', 'khoa noi tiet', 'noi tiet'] },
    { id: 'urology', phrases: ['tiet nieu nam khoa', 'khoa tiet nieu', 'nam khoa', 'tiet nieu'] },
    { id: 'dentistry', phrases: ['khoa rang ham mat', 'rang ham mat', 'nha khoa'] },
    { id: 'infectious', phrases: ['khoa truyen nhiem', 'truyen nhiem'] },
    { id: 'nutrition', phrases: ['dinh duong vi chat', 'khoa dinh duong', 'dinh duong', 'vi chat'] },
    { id: 'internal', phrases: ['noi tong quat', 'khoa noi'] },
  ];

  // Brand shorthand aliases mapped to normalized substring patterns found in real catalogue brands
  const BRAND_SHORTHANDS = [
    ['dhg', 'dhg pharma'],
    ['duoc hau giang', 'dhg pharma'],
    ['hau giang', 'dhg pharma'],
    ['nam ha', 'naphaco - nam ha'],
    ['naphaco', 'naphaco - nam ha'],
    ['cuu long', 'pharimexco - duoc pham cuu long'],
    ['pharimexco', 'pharimexco - duoc pham cuu long'],
    ['vinh phuc', 'vinphaco - vinh phuc'],
    ['vinphaco', 'vinphaco - vinh phuc'],
    ['hd pharma', 'hai duong - hd pharma'],
    ['hai duong', 'hai duong - hd pharma'],
    ['binh dinh', 'bidiphar - binh dinh'],
    ['bidiphar', 'bidiphar - binh dinh'],
    ['nadyphar', 'nadyphar - duoc pham 2/9'],
    ['duoc 2/9', 'nadyphar - duoc pham 2/9'],
    ['mega', 'mega we care'],
    ['j&j', 'johnson & johnson'],
    ['johnson', 'johnson & johnson'],
    ['shinpoong', 'shinpoong daewoo'],
    ['daewoo', 'shinpoong daewoo'],
    ['merap', 'merap group'],
    ['cpc1', 'cpc1 ha noi'],
    ['biopharco', 'biopharco - nha trang'],
    ['astra', 'astrazeneca'],
  ];

  const PREGNANCY_PHRASES = [
    'phu nu mang thai', 'phu nu co thai', 'me cho con bu', 'cho con bu', 'mang thai', 'thai ky', 'ba bau', 'co bau', 'me bau',
  ];

  const GREETING_PHRASES = [
    'xin chao', 'chao ban', 'chao shop', 'chao ad', 'hello', 'hi', 'alo', 'hey',
    'ban lam duoc gi', 'huong dan', 'giup gi duoc', 'bat dau', 'menu',
  ];

  const PAGINATE_PHRASES = [
    'xem them', 'them ket qua', 'con nua khong', 'hien them', 'them san pham', 'tiep theo', 'xem tiep',
  ];

  const PRICE_QUERY_PHRASES = [
    'gia bao nhieu', 'bao nhieu tien', 'xem gia', 'bang gia', 'gia ban', 'gia si', 'bao gia',
  ];

  const ORDER_CONTACT_PHRASES = [
    'dat hang nhu the nao', 'cach dat hang', 'dat hang', 'dang ky tai khoan', 'dang ky', 'tai khoan', 'dang nhap',
    'zalo', 'hotline', 'lien he', 'so dien thoai', 'dien thoai', 'tu van truc tiep', 'duoc si tu van', 'mua si', 'ho so doanh nghiep',
  ];

  const DETAIL_ATTRIBUTE_PATTERNS = {
    active: ['hoat chat', 'thanh phan', 'chua gi', 'ham luong'],
    indication: ['chi dinh', 'cong dung', 'tac dung', 'tri gi', 'chua gi', 'dung de lam gi', 'dung cho benh gi'],
    availability: ['con hang khong', 'con khong', 'het hang khong', 'tinh trang kho', 'kho nao', 'co hang khong'],
    spec: ['quy cach', 'dong goi', 'may vien', 'bao nhieu vien', 'dung tich'],
  };

  function getGroupSafe(product, groupsApi) {
    try {
      if (groupsApi && typeof groupsApi.groupFor === 'function') {
        return groupsApi.groupFor(product) || { id: 'unassigned', label: 'Chưa phân nhóm' };
      }
    } catch {}
    return { id: 'unassigned', label: 'Chưa phân nhóm' };
  }

  function getDepartmentsSafe(product, deptsApi) {
    try {
      if (deptsApi && typeof deptsApi.departmentsFor === 'function') {
        return deptsApi.departmentsFor(product) || [];
      }
    } catch {}
    return [];
  }

  function warehouseMatches(product, wh) {
    if (!wh || wh === 'all') return true;
    if (product.availability === 'out_of_stock') return false;
    const split = product.warehouses && typeof product.warehouses === 'object';
    if (!split) return wh === 'dn';
    if (wh === 'dn') return product.warehouses.dn === 'in_stock';
    if (wh === 'bd') return product.warehouses.bd === 'in_stock';
    if (wh === 'both') return product.warehouses.dn === 'in_stock' && product.warehouses.bd === 'in_stock';
    return true;
  }

  function stripPhrasesFromText(normQuery, phrases) {
    let cleaned = ` ${normQuery} `;
    const sorted = [...phrases]
      .map(p => normalizeText(p))
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    for (const p of sorted) {
      cleaned = cleaned.replace(new RegExp(`(?:^|\\s)${escapeRegExp(p)}(?=$|\\s)`, 'g'), ' ');
    }
    return cleaned.replace(/\s+/g, ' ').trim();
  }

  function buildIndex(rawProducts, groupsApi, deptsApi) {
    const visible = (Array.isArray(rawProducts) ? rawProducts : []).filter(p => p && p.visible !== false);
    const brandMap = new Map();
    const items = visible.map(p => {
      const group = getGroupSafe(p, groupsApi);
      const depts = getDepartmentsSafe(p, deptsApi);
      const nameNorm = normalizeText(p.name);
      const brandNorm = normalizeText(p.brand);
      const activeNorm = normalizeText(p.active);
      const indNorm = normalizeText(p.indication);
      const catNorm = normalizeText(p.category);
      const specNorm = normalizeText(p.spec);
      const groupNorm = normalizeText(group.label);
      const deptNorm = depts.map(d => normalizeText(d.label)).join(' ');
      if (brandNorm && !brandMap.has(brandNorm)) {
        brandMap.set(brandNorm, p.brand);
      }
      return {
        product: p,
        idStr: String(p.productId || '').trim(),
        nameNorm,
        nameCompact: compactText(p.name),
        brandNorm,
        activeNorm,
        indNorm,
        catNorm,
        specNorm,
        groupId: group.id || 'unassigned',
        groupParent: group.parent || '',
        groupLabel: group.label || '',
        groupNorm,
        deptIds: new Set(depts.map(d => d.id)),
        deptLabels: depts.map(d => d.label),
        deptNorm,
      };
    });

    const brandsSorted = [...brandMap.entries()]
      .map(([norm, original]) => ({ norm, firstWord: norm.split(' ')[0] || '', original }))
      .sort((a, b) => b.norm.length - a.norm.length);

    return { items, brandsSorted, count: items.length };
  }

  function detectBrand(normQuery, brandsSorted, excludedPhrases = []) {
    const searchArea = stripPhrasesFromText(normQuery, excludedPhrases);
    if (!searchArea) return null;

    // 1. Direct longest match against full normalized brand names
    for (const b of brandsSorted) {
      if (b.norm.length >= 3 && hasPhrase(searchArea, b.norm)) {
        const family = !b.norm.includes(' ') && !GENERIC_BRAND_WORDS.has(b.norm)
          ? brandsSorted.filter(x => x.firstWord === b.norm)
          : [b];
        const names = family.length > 0 && family.length <= 3 ? family.map(x => x.original) : [b.original];
        return { matchedText: b.norm, brandNames: names, displayBrand: b.original };
      }
    }
    // 2. Curated shorthand aliases (DHG, Nam Hà, Mega, Shinpoong, Astra, ...)
    for (const [alias, targetNorm] of BRAND_SHORTHANDS) {
      if (hasPhrase(searchArea, alias)) {
        const matched = brandsSorted.filter(b => b.norm === targetNorm || b.norm.includes(targetNorm));
        if (matched.length) {
          return {
            matchedText: alias,
            brandNames: matched.map(m => m.original),
            displayBrand: matched[0].original,
          };
        }
      }
    }
    // 3. Brand family prefix (e.g. "sanofi" -> ["Sanofi", "Sanofi RX"]) matching the brand's leading word
    const tokens = searchArea.split(' ').filter(t => t.length >= 4 && !STOP_WORDS.has(t) && !GENERIC_BRAND_WORDS.has(t));
    for (const token of tokens) {
      const family = brandsSorted.filter(b => b.firstWord === token);
      if (family.length > 0 && family.length <= 3) {
        return {
          matchedText: token,
          brandNames: family.map(m => m.original),
          displayBrand: family[0].original,
        };
      }
    }
    return null;
  }

  function detectCategory(normQuery) {
    for (const cat of CATEGORY_ALIASES) {
      for (const phrase of cat.phrases) {
        if (hasPhrase(normQuery, phrase)) {
          return { label: cat.label, matchedPhrase: phrase };
        }
      }
    }
    return null;
  }

  function detectDepartments(normQuery, deptsApi) {
    const found = [];
    const seen = new Set();
    for (const alias of DEPARTMENT_ALIASES) {
      for (const phrase of alias.phrases) {
        if (hasPhrase(normQuery, phrase)) {
          if (!seen.has(alias.id)) {
            seen.add(alias.id);
            const label = deptsApi?.labelFor?.(alias.id) || alias.id;
            found.push({ id: alias.id, label, matchedPhrase: phrase });
          }
          break;
        }
      }
    }
    if (deptsApi && Array.isArray(deptsApi.definitions)) {
      for (const def of deptsApi.definitions) {
        if (seen.has(def.id)) continue;
        const labelNorm = normalizeText(def.label);
        if (labelNorm.length >= 4 && hasPhrase(normQuery, labelNorm)) {
          seen.add(def.id);
          found.push({ id: def.id, label: def.label, matchedPhrase: labelNorm });
        }
      }
    }
    return found;
  }

  function detectTopics(normQuery, rawText = '', excludedPhrases = []) {
    const searchArea = excludedPhrases.length ? stripPhrasesFromText(normQuery, excludedPhrases) : normQuery;
    const matched = [];
    for (const rule of TOPIC_RULES) {
      const hits = searchArea ? rule.phrases.filter(p => hasPhrase(searchArea, p)) : [];
      if (!hits.length && rule.rawAccentRegex && rule.rawAccentRegex.test(rawText)) {
        hits.push(rule.phrases[0] || normalizeText(rawText.match(rule.rawAccentRegex)[0]));
      }
      if (hits.length) {
        matched.push({ rule, hits });
      }
    }
    return matched;
  }

  function detectWarehouse(normQuery) {
    if (hasPhrase(normQuery, 'ca 2 kho') || hasPhrase(normQuery, 'ca hai kho') || hasPhrase(normQuery, '2 kho')) return 'both';
    if (hasPhrase(normQuery, 'kho da nang') || hasPhrase(normQuery, 'da nang') || hasPhrase(normQuery, 'kho dn')) return 'dn';
    if (hasPhrase(normQuery, 'kho bd') || hasPhrase(normQuery, 'binh duong') || hasPhrase(normQuery, 'mien nam')) return 'bd';
    return null;
  }

  function detectAvailability(normQuery) {
    if (hasPhrase(normQuery, 'con hang') || hasPhrase(normQuery, 'san hang') || hasPhrase(normQuery, 'co san')) return 'in_stock';
    if (hasPhrase(normQuery, 'tam het hang') || hasPhrase(normQuery, 'het hang') || hasPhrase(normQuery, 'tam het')) return 'out_of_stock';
    return null;
  }

  function detectProductId(normQuery, index) {
    const explicit = normQuery.match(/(?:ma|id|sp|#)\s*(\d{3,8})\b/);
    const candidate = explicit ? explicit[1] : (/^\d{3,8}$/.test(normQuery) ? normQuery : null);
    if (!candidate) return null;
    return index.items.find(item => item.idStr === candidate) || null;
  }

  function detectPriceAsk(normQuery) {
    if (PRICE_QUERY_PHRASES.some(p => hasPhrase(normQuery, p))) return true;
    if (hasPhrase(normQuery, 'gia') && (hasPhrase(normQuery, 'bao nhieu') || hasPhrase(normQuery, 'nhieu') || /^gia\b/.test(normQuery))) {
      return true;
    }
    return false;
  }

  function extractContentTokens(normQuery, stripPhrases = []) {
    const cleaned = stripPhrasesFromText(normQuery, stripPhrases);
    const rawTokens = cleaned.split(/\s+/).filter(Boolean);
    const out = [];
    for (const t of rawTokens) {
      if (t.length < 2) continue;
      if (STOP_WORDS.has(t)) continue;
      if (t.length === 2 && AMBIGUOUS_SHORT_TOKENS.has(t)) continue;
      if (!out.includes(t)) out.push(t);
    }
    return out;
  }

  function buildContentCompact(normQuery, stripPhrases = []) {
    const cleaned = stripPhrasesFromText(normQuery, stripPhrases);
    const kept = cleaned.split(/\s+/).filter(w => w && !STOP_WORDS.has(w));
    return kept.join('');
  }

  function expandTokenVariants(token) {
    const variants = [token];
    if (TERM_SYNONYMS[token]) {
      for (const alt of TERM_SYNONYMS[token]) {
        const normAlt = normalizeText(alt);
        if (normAlt && !variants.includes(normAlt)) variants.push(normAlt);
      }
    }
    if (token.length >= 6 && token.endsWith('e')) {
      const noE = token.slice(0, -1);
      if (!variants.includes(noE)) variants.push(noE);
    } else if (token.length >= 5 && /[lnmr]$/.test(token)) {
      const withE = token + 'e';
      if (!variants.includes(withE)) variants.push(withE);
    }
    return variants;
  }

  function scoreItem(item, parsed) {
    const {
      compactQuery,
      contentCompact,
      tokens,
      topics,
      departments,
      brandMatch,
      categoryMatch,
      availabilityFilter,
      warehouseFilter,
      isPaediatricQuery,
    } = parsed;

    // Hard filters when explicitly requested
    if (categoryMatch && item.product.category !== categoryMatch.label) return -1;
    if (availabilityFilter && item.product.availability !== availabilityFilter) return -1;
    if (warehouseFilter && !warehouseMatches(item.product, warehouseFilter)) return -1;

    // Strict AGENTS.md rule: never infer paediatric suitability from keywords;
    // when customer asks for children/paediatrics, restrict strictly to reviewed paediatrics department.
    if (isPaediatricQuery && !item.deptIds.has('paediatrics')) return -1;

    if (brandMatch && !brandMatch.brandNames.includes(item.product.brand)) return -1;

    const explicitDepts = departments.filter(d => d.id !== 'paediatrics');
    const deptHit = explicitDepts.some(d => item.deptIds.has(d.id));
    if (explicitDepts.length > 0 && !deptHit) return -1;

    let score = 0;
    let semanticEvidence = 0;

    // 1. Direct compact product name match (handles hyphenated names like "Klenzit-C", "Coldi-B", "Nexium 40mg")
    const bestCompact = contentCompact && contentCompact.length >= 4 ? contentCompact : compactQuery;
    if (bestCompact && bestCompact.length >= 4 && item.nameCompact.includes(bestCompact)) {
      score += item.nameCompact.startsWith(bestCompact) ? 560 : 450;
      semanticEvidence += 3;
    } else if (compactQuery.length >= 4 && compactQuery !== bestCompact && item.nameCompact.includes(compactQuery)) {
      score += item.nameCompact.startsWith(compactQuery) ? 540 : 430;
      semanticEvidence += 3;
    }

    // 2. Curated topic -> reviewed product-groups.js + user-typed phrase specificity boost
    if (topics.length) {
      let topicMatchedGroup = false;
      let topicMatchedKeyword = false;
      for (const { rule, hits } of topics) {
        if (rule.groups.includes(item.groupId) || rule.groups.includes(item.groupParent)) {
          score += 200;
          topicMatchedGroup = true;
          semanticEvidence += 2;
        }
        let hitBoost = 0;
        for (const phrase of hits) {
          if (phrase.length < 3) continue;
          if (hasPhrase(item.nameNorm, phrase) || hasPhrase(item.groupNorm, phrase)) {
            hitBoost += 75;
            topicMatchedKeyword = true;
            semanticEvidence += 1;
          } else if (hasPhrase(item.indNorm, phrase) || hasPhrase(item.activeNorm, phrase)) {
            hitBoost += 55;
            topicMatchedKeyword = true;
            semanticEvidence += 1;
          }
        }
        score += Math.min(hitBoost, 160);
        if (!topicMatchedGroup && !topicMatchedKeyword) {
          const hitText = hits.join(' ');
          for (const kw of rule.keywords) {
            const kwWords = kw.split(' ').filter(w => w.length >= 3);
            const relevantToUser = kwWords.some(w => hasPhrase(hitText, w));
            if (relevantToUser && (hasPhrase(item.indNorm, kw) || hasPhrase(item.activeNorm, kw) || hasPhrase(item.nameNorm, kw))) {
              score += 70;
              topicMatchedKeyword = true;
              semanticEvidence += 1;
              break;
            }
          }
        }
      }
      if (topicMatchedGroup && topicMatchedKeyword) score += 45;
      // Strict topical relevance: when a symptom/topic was explicitly requested, require topic match
      if (!topicMatchedGroup && !topicMatchedKeyword) return -1;
    }

    // 3. Explicit department score bonus
    if (deptHit) {
      score += 120;
      if (!topics.length && !tokens.length) semanticEvidence += 2;
    }

    // 4. Token-level scoring across name, active ingredient, indication, group
    let matchedTokens = 0;
    let exactDrugWordHit = false;
    for (const token of tokens) {
      const variants = expandTokenVariants(token);
      let bestTokenScore = 0;

      for (const v of variants) {
        const isExactVariant = v === token;
        const weightFactor = isExactVariant ? 1 : 0.85;
        if (hasPhrase(item.nameNorm, v)) {
          bestTokenScore = Math.max(bestTokenScore, Math.round(230 * weightFactor));
          exactDrugWordHit = true;
        } else if (v.length >= 4 && hasWordPrefix(item.nameNorm, v)) {
          bestTokenScore = Math.max(bestTokenScore, Math.round(155 * weightFactor));
        }
        if (hasPhrase(item.activeNorm, v)) {
          bestTokenScore = Math.max(bestTokenScore, Math.round(215 * weightFactor));
          exactDrugWordHit = true;
        } else if (v.length >= 4 && hasWordPrefix(item.activeNorm, v)) {
          bestTokenScore = Math.max(bestTokenScore, Math.round(145 * weightFactor));
        }
        if (hasPhrase(item.indNorm, v)) {
          bestTokenScore = Math.max(bestTokenScore, Math.round(105 * weightFactor));
        } else if (v.length >= 5 && hasWordPrefix(item.indNorm, v)) {
          bestTokenScore = Math.max(bestTokenScore, Math.round(65 * weightFactor));
        }
        if (hasPhrase(item.groupNorm, v)) {
          bestTokenScore = Math.max(bestTokenScore, Math.round(90 * weightFactor));
        }
      }

      if (bestTokenScore > 0) {
        matchedTokens++;
        score += bestTokenScore;
        semanticEvidence++;
      }
    }

    // Multi-token completeness bonus / gibberish rejection
    if (tokens.length >= 2 && matchedTokens === tokens.length) {
      score += 130;
    } else if (tokens.length >= 3 && matchedTokens / tokens.length < 0.75 && !topics.length && !brandMatch && !deptHit && !isPaediatricQuery) {
      return -1;
    } else if (tokens.length === 2 && matchedTokens < 2 && !exactDrugWordHit && !topics.length && !brandMatch && !deptHit && !isPaediatricQuery) {
      return -1;
    } else if (tokens.length >= 2 && matchedTokens === 0 && !topics.length) {
      return -1;
    }

    // Pure filter-only queries (e.g. "Sản phẩm hãng Domesco còn hàng", "Khoa Nhi", "Dược mỹ phẩm")
    const hasFilterOnly =
      (brandMatch || categoryMatch || explicitDepts.length > 0 || isPaediatricQuery || warehouseFilter || availabilityFilter) &&
      tokens.length === 0 &&
      topics.length === 0;
    if (hasFilterOnly) {
      score += 100;
      semanticEvidence += 1;
    }

    if (semanticEvidence === 0) return -1;

    // Gentle preference for in-stock items on equal relevance (never hides exact out-of-stock matches)
    if (item.product.availability === 'in_stock') {
      score += 22;
      if (item.product.warehouses?.dn === 'in_stock' && item.product.warehouses?.bd === 'in_stock') {
        score += 4;
      }
    }

    return score;
  }

  function detectAttributeAsk(normQuery) {
    for (const [attr, phrases] of Object.entries(DETAIL_ATTRIBUTE_PATTERNS)) {
      if (phrases.some(p => hasPhrase(normQuery, p))) return attr;
    }
    return null;
  }

  function isRefinementUtterance(normQuery, { availabilityFilter, warehouseFilter, categoryMatch, brandMatch, departments }) {
    // Explicit fresh-query starters must NOT refine the previous query
    if (/^(?:san pham|thuoc|tim|kiem|cho toi|cho minh|tu van|goi y|liet ke|danh sach|khoa)\b/.test(normQuery)) {
      return false;
    }
    // Explicit refinement starters ("chỉ ...", "lọc ...", "của hãng ...")
    if (/^(?:chi|loc|cua hang|loai|dang|them loc)\b/.test(normQuery)) {
      return Boolean(availabilityFilter || warehouseFilter || categoryMatch || brandMatch || departments.length);
    }
    // Short modifier-only replies (e.g. "còn hàng", "kho Đà Nẵng", "không kê đơn")
    const wordCount = normQuery.split(/\s+/).filter(Boolean).length;
    if (wordCount <= 4 && (availabilityFilter || warehouseFilter || categoryMatch) && !brandMatch && !departments.length) {
      return true;
    }
    return false;
  }

  function buildNotices(products, { isPregnancy, isPaediatric }) {
    const notices = [];
    if (isPregnancy) {
      notices.push('Phụ nữ mang thai hoặc đang cho con bú không nên tự ý dùng thuốc; vui lòng tham khảo ý kiến bác sĩ hoặc nhắn Zalo OA để dược sĩ hỗ trợ kiểm tra.');
    }
    if (isPaediatric) {
      notices.push('Danh sách ưu tiên các sản phẩm khoa Nhi đã được rà soát; vẫn cần tuân thủ độ tuổi, cân nặng và hướng dẫn của bác sĩ/dược sĩ.');
    }
    if (products.some(p => p.category === 'Thuốc kê đơn')) {
      notices.push('Lưu ý: Thuốc kê đơn chỉ sử dụng theo chỉ định của bác sĩ.');
    }
    return notices.join(' ');
  }

  function buildFollowUpSuggestions(state, parsed) {
    const suggestions = [];
    const remaining = Math.max(0, state.lastResults.length - state.shownCount);
    if (remaining > 0) {
      suggestions.push({
        label: `Xem thêm (${remaining} sản phẩm)`,
        query: 'Xem thêm',
      });
    }
    if (!parsed.availabilityFilter && state.lastResults.some(p => p.availability === 'out_of_stock') && state.lastResults.some(p => p.availability === 'in_stock')) {
      suggestions.push({ label: 'Chỉ xem còn hàng', query: 'Chỉ xem còn hàng' });
    }
    if (!parsed.categoryMatch && state.lastResults.length >= 3) {
      const hasOtc = state.lastResults.some(p => p.category === 'Thuốc không kê đơn');
      const hasRx = state.lastResults.some(p => p.category === 'Thuốc kê đơn');
      if (hasOtc && hasRx) {
        suggestions.push({ label: 'Chỉ thuốc không kê đơn', query: 'Chỉ thuốc không kê đơn' });
      }
    }
    if (!parsed.warehouseFilter && state.lastResults.length >= 3) {
      const hasDn = state.lastResults.some(p => warehouseMatches(p, 'dn'));
      const hasBd = state.lastResults.some(p => warehouseMatches(p, 'bd'));
      if (hasDn && hasBd) {
        suggestions.push({ label: 'Còn ở Kho Đà Nẵng', query: 'Kho Đà Nẵng' });
      }
    }
    return suggestions.slice(0, 4);
  }

  function buildAppliedFilter(parsed) {
    const filter = {};
    let exactCount = true;
    if (parsed.categoryMatch) filter.category = parsed.categoryMatch.label;
    if (parsed.brandMatch && parsed.brandMatch.brandNames.length === 1) filter.brand = parsed.brandMatch.brandNames[0];
    if (parsed.departments.length === 1) {
      filter.department = parsed.departments[0].id;
    } else if (parsed.topics.length === 1) {
      const rule = parsed.topics[0].rule;
      if (rule.groups.length === 1) {
        filter.group = rule.groups[0];
      } else if (rule.groups.length > 1) {
        filter.group = rule.groups[0];
        exactCount = false;
      }
    }
    if (parsed.warehouseFilter) filter.warehouse = parsed.warehouseFilter;
    if (parsed.availabilityFilter === 'in_stock') filter.inStock = true;
    if (!Object.keys(filter).length && parsed.tokens.length) {
      filter.query = parsed.tokens.slice(0, 3).join(' ');
      exactCount = false;
    }
    if (!Object.keys(filter).length) return null;
    if (parsed.topics.length > 1 || (parsed.topics.length === 1 && parsed.tokens.length > 0)) {
      exactCount = false;
    }
    return { ...filter, exactCount };
  }

  function createSession({ getProducts, groupsApi, deptsApi } = {}) {
    let cachedListRef = null;
    let cachedIndex = null;

    const state = {
      lastParsed: null,
      lastResults: [],
      shownCount: 0,
      lastSingleProduct: null,
    };

    function getIndex() {
      const list = typeof getProducts === 'function' ? getProducts() : (Array.isArray(getProducts) ? getProducts : []);
      if (list !== cachedListRef || !cachedIndex) {
        cachedListRef = list;
        cachedIndex = buildIndex(list, groupsApi, deptsApi);
      }
      return cachedIndex;
    }

    function reset() {
      state.lastParsed = null;
      state.lastResults = [];
      state.shownCount = 0;
      state.lastSingleProduct = null;
    }

    function getWelcome() {
      const index = getIndex();
      return {
        intent: 'greeting',
        message: `Xin chào! Mình là trợ lý tra cứu sản phẩm An Tín Pharma (${index.count.toLocaleString('vi-VN')} sản phẩm trong danh mục). Bạn có thể nhập tên thuốc, hoạt chất, triệu chứng/chỉ định, hãng sản xuất hoặc chuyên khoa để mình tìm nhanh giúp nhé.`,
        notice: '',
        products: [],
        totalMatches: 0,
        remainingCount: 0,
        appliedFilter: null,
        showZaloCta: false,
        suggestions: [
          { label: 'Đau dạ dày, trào ngược', query: 'Thuốc đau dạ dày trào ngược' },
          { label: 'Ho, đau họng, cảm lạnh', query: 'Ho đau họng cảm lạnh còn hàng' },
          { label: 'Giảm đau, hạ sốt', query: 'Thuốc giảm đau hạ sốt không kê đơn' },
          { label: 'Trị mụn khoa Da liễu', query: 'Sản phẩm khoa da liễu trị mụn' },
          { label: 'Sản phẩm khoa Nhi', query: 'Sản phẩm khoa Nhi còn hàng' },
          { label: 'Hãng Domesco', query: 'Sản phẩm hãng Domesco còn hàng' },
        ],
      };
    }

    function answer(rawInput) {
      const text = String(rawInput || '').trim();
      const index = getIndex();
      if (!text) return getWelcome();

      const normQuery = normalizeText(text);
      const compactQuery = compactText(text);

      // 1. Pagination follow-up ("xem thêm")
      if (state.lastResults.length > 0 && PAGINATE_PHRASES.some(p => hasPhrase(normQuery, p))) {
        const nextSlice = state.lastResults.slice(state.shownCount, state.shownCount + MAX_RESULTS_PER_PAGE);
        if (!nextSlice.length) {
          return {
            intent: 'paginate',
            message: `Mình đã hiển thị hết toàn bộ ${state.lastResults.length} sản phẩm phù hợp cho truy vấn vừa rồi. Bạn có thể nhập từ khóa khác hoặc nhắn Zalo OA để dược sĩ hỗ trợ thêm nhé.`,
            notice: '',
            products: [],
            totalMatches: state.lastResults.length,
            remainingCount: 0,
            appliedFilter: state.lastParsed ? buildAppliedFilter(state.lastParsed) : null,
            showZaloCta: true,
            suggestions: [
              { label: 'Tìm sản phẩm khác', query: 'Xin chào' },
            ],
          };
        }
        state.shownCount += nextSlice.length;
        const remaining = Math.max(0, state.lastResults.length - state.shownCount);
        return {
          intent: 'paginate',
          message: `Tiếp theo là ${nextSlice.length} sản phẩm (${state.shownCount}/${state.lastResults.length}):`,
          notice: buildNotices(nextSlice, {
            isPregnancy: Boolean(state.lastParsed?.isPregnancy),
            isPaediatric: Boolean(state.lastParsed?.isPaediatricQuery),
          }),
          products: nextSlice,
          totalMatches: state.lastResults.length,
          remainingCount: remaining,
          appliedFilter: state.lastParsed ? buildAppliedFilter(state.lastParsed) : null,
          showZaloCta: false,
          suggestions: buildFollowUpSuggestions(state, state.lastParsed || {}),
        };
      }

      const isGreeting = GREETING_PHRASES.some(p => normQuery === p || hasPhrase(normQuery, p));
      const isPregnancy = PREGNANCY_PHRASES.some(p => hasPhrase(normQuery, p));
      const isPriceAsk = detectPriceAsk(normQuery);
      const isContactOrOrderAsk = ORDER_CONTACT_PHRASES.some(p => hasPhrase(normQuery, p));
      const attributeAsk = detectAttributeAsk(normQuery);

      // 2. Exact Product ID lookup
      const idHit = detectProductId(normQuery, index);
      if (idHit) {
        const p = idHit.product;
        state.lastResults = [p];
        state.shownCount = 1;
        state.lastSingleProduct = p;
        state.lastParsed = {
          normQuery, compactQuery, tokens: [idHit.idStr], topics: [], departments: [],
          brandMatch: null, categoryMatch: null, availabilityFilter: null, warehouseFilter: null,
          isPaediatricQuery: false, isPregnancy,
        };
        return formatSingleProductReply(p, { attributeAsk, isPriceAsk, isPregnancy });
      }

      // 3. Detect structured entities (departments & categories BEFORE topics & brands to prevent sub-phrase collisions)
      const categoryMatch = detectCategory(normQuery);
      const departments = detectDepartments(normQuery, deptsApi);
      const isPaediatricQuery = departments.some(d => d.id === 'paediatrics');
      const preTopicStrip = [
        ...(categoryMatch ? [categoryMatch.matchedPhrase] : []),
        ...departments.map(d => d.matchedPhrase),
      ];
      const topics = detectTopics(normQuery, text, preTopicStrip);
      const availabilityFilter = detectAvailability(normQuery);
      const warehouseFilter = detectWarehouse(normQuery);

      const preBrandStrip = [
        ...preTopicStrip,
        ...topics.flatMap(t => t.hits),
        ...PREGNANCY_PHRASES,
      ];
      const brandMatch = detectBrand(normQuery, index.brandsSorted, preBrandStrip);

      const stripPhrases = [
        ...preBrandStrip,
        ...(brandMatch ? [brandMatch.matchedText] : []),
        ...(isGreeting ? GREETING_PHRASES : []),
        ...PRICE_QUERY_PHRASES,
        ...ORDER_CONTACT_PHRASES,
        ...(availabilityFilter ? ['tam het hang', 'con hang', 'san hang', 'co san', 'het hang', 'tam het'] : []),
        ...(warehouseFilter ? ['ca hai kho', 'ca 2 kho', 'kho da nang', 'da nang', 'kho dn', 'kho bd', 'binh duong', 'mien nam', '2 kho'] : []),
        ...Object.values(DETAIL_ATTRIBUTE_PATTERNS).flat(),
      ];

      const tokens = extractContentTokens(normQuery, stripPhrases);
      const contentCompact = buildContentCompact(normQuery, stripPhrases);
      const hasProductSignal = Boolean(
        brandMatch || categoryMatch || departments.length || topics.length || availabilityFilter || warehouseFilter || tokens.length || contentCompact.length >= 4
      );

      // 4. Follow-up attribute question about the last single product
      if (!hasProductSignal && state.lastSingleProduct && (attributeAsk || isPriceAsk)) {
        return formatSingleProductReply(state.lastSingleProduct, { attributeAsk, isPriceAsk, isPregnancy });
      }

      // 5. Pure greeting / help
      if (isGreeting && !hasProductSignal && !isPregnancy && !isPriceAsk && !isContactOrOrderAsk) {
        return getWelcome();
      }

      // 6. Pure pregnancy/breastfeeding query without a specific named medicine
      if (isPregnancy && !brandMatch && tokens.length === 0) {
        return {
          intent: 'pregnancy_guard',
          message: 'Đối với phụ nữ mang thai hoặc đang cho con bú, việc sử dụng bất kỳ thuốc hay sản phẩm hỗ trợ nào cần có tư vấn trực tiếp của bác sĩ/dược sĩ để đảm bảo an toàn cho mẹ và bé. Trợ lý không tự ý chọn thuốc thay bác sĩ — bạn hãy nhắn Zalo OA An Tín Pharma để dược sĩ kiểm tra giúp nhé.',
          notice: 'Không tự ý dùng thuốc trong thai kỳ hoặc khi cho con bú khi chưa có chỉ định y tế.',
          products: [],
          totalMatches: 0,
          remainingCount: 0,
          appliedFilter: null,
          showZaloCta: true,
          suggestions: [
            { label: 'Tìm sản phẩm khác', query: 'Xin chào' },
          ],
        };
      }

      // 7. Pure price / account / contact query without product keywords
      if ((isPriceAsk || isContactOrOrderAsk) && !hasProductSignal) {
        if (isPriceAsk) {
          return {
            intent: 'price_help',
            message: 'Tại antinpharma.vn, bảng giá bán được bảo mật riêng cho khách hàng đã đăng nhập tài khoản. Bạn chỉ cần đăng nhập (hoặc đăng ký tài khoản doanh nghiệp/nhà thuốc) để xem giá trực tiếp trên từng sản phẩm, hoặc gửi tên thuốc cho mình để tìm sản phẩm trước nhé.',
            notice: '',
            products: [],
            totalMatches: 0,
            remainingCount: 0,
            appliedFilter: null,
            showZaloCta: true,
            suggestions: [
              { label: 'Tìm Nexium 40mg', query: 'Nexium 40mg' },
              { label: 'Thuốc giảm đau hạ sốt', query: 'Thuốc giảm đau hạ sốt' },
            ],
          };
        }
        return {
          intent: 'contact_help',
          message: 'Để xem giá và gửi yêu cầu đặt hàng trực tiếp, bạn bấm nút "Đăng nhập" ở góc trên bên phải (hoặc đăng ký tài khoản B2B cho nhà thuốc/quầy thuốc/phòng khám). Nếu cần dược sĩ tư vấn trực tiếp, bạn bấm nút Zalo OA bên dưới nhé.',
          notice: '',
          products: [],
          totalMatches: 0,
          remainingCount: 0,
          appliedFilter: null,
          showZaloCta: true,
          suggestions: [
            { label: 'Tìm theo triệu chứng', query: 'Thuốc đau dạ dày' },
            { label: 'Tìm theo hãng Domesco', query: 'Sản phẩm hãng Domesco' },
          ],
        };
      }

      // 8. Check if user is refining the previous result set
      const isPureRefinement = Boolean(
        state.lastParsed &&
        state.lastResults.length > 0 &&
        !topics.length &&
        tokens.length === 0 &&
        !isPregnancy &&
        isRefinementUtterance(normQuery, { availabilityFilter, warehouseFilter, categoryMatch, brandMatch, departments })
      );

      let parsed = {
        normQuery,
        compactQuery,
        contentCompact,
        tokens,
        topics,
        departments,
        brandMatch,
        categoryMatch,
        availabilityFilter,
        warehouseFilter,
        isPaediatricQuery,
        isPregnancy,
      };

      if (isPureRefinement) {
        const prev = state.lastParsed;
        parsed = {
          ...prev,
          availabilityFilter: availabilityFilter || prev.availabilityFilter,
          warehouseFilter: warehouseFilter || prev.warehouseFilter,
          categoryMatch: categoryMatch || prev.categoryMatch,
          brandMatch: brandMatch || prev.brandMatch,
          departments: departments.length ? departments : prev.departments,
          isPaediatricQuery: isPaediatricQuery || prev.isPaediatricQuery,
        };
      }

      // 9. Pregnancy safety guard on symptom queries without an explicit named drug
      if (isPregnancy && !brandMatch) {
        const exactNameHit = index.items.find(it =>
          tokens.length > 0 && tokens.some(t => t.length >= 5 && hasPhrase(it.nameNorm, t))
        );
        if (!exactNameHit) {
          return {
            intent: 'pregnancy_guard',
            message: 'Bạn đang hỏi sản phẩm cho phụ nữ mang thai/cho con bú. Để đảm bảo an toàn, trợ lý không tự gợi ý thuốc theo triệu chứng cho đối tượng này. Vui lòng trao đổi với bác sĩ hoặc nhắn Zalo OA An Tín Pharma để dược sĩ hỗ trợ kiểm tra sản phẩm phù hợp.',
            notice: 'Thông tin tư vấn thuốc cho thai phụ/mẹ cho con bú cần xác nhận trực tiếp từ bác sĩ hoặc dược sĩ.',
            products: [],
            totalMatches: 0,
            remainingCount: 0,
            appliedFilter: null,
            showZaloCta: true,
            suggestions: [
              { label: 'Tìm sản phẩm khác', query: 'Xin chào' },
            ],
          };
        }
      }

      // 10. Score & rank catalogue items
      const scored = [];
      for (const item of index.items) {
        const s = scoreItem(item, parsed);
        if (s > 0) scored.push({ item, score: s });
      }
      scored.sort((a, b) =>
        b.score - a.score ||
        (b.item.product.availability === 'in_stock' ? 1 : 0) - (a.item.product.availability === 'in_stock' ? 1 : 0) ||
        a.item.product.name.localeCompare(b.item.product.name, 'vi')
      );

      if (!scored.length) {
        return {
          intent: 'no_match',
          message: isPureRefinement
            ? 'Không có sản phẩm nào trong kết quả trước khớp thêm điều kiện lọc này. Bạn thử bỏ bớt điều kiện hoặc tìm từ khóa khác nhé.'
            : `Mình chưa tìm thấy sản phẩm khớp với "${text}" trong danh mục hiện có. Bạn thử nhập tên hoạt chất (VD: Paracetamol, Esomeprazole, Amoxicillin), tên hãng (VD: Domesco, DHG, Stella) hoặc nhắn Zalo OA để nhân viên kiểm tra giúp nhé.`,
          notice: '',
          products: [],
          totalMatches: 0,
          remainingCount: 0,
          appliedFilter: null,
          showZaloCta: true,
          suggestions: [
            { label: 'Đau dạ dày, trào ngược', query: 'Thuốc đau dạ dày trào ngược' },
            { label: 'Ho, đau họng, cảm lạnh', query: 'Ho đau họng cảm lạnh' },
            { label: 'Giảm đau, hạ sốt', query: 'Giảm đau hạ sốt' },
            { label: 'Sản phẩm khoa Da liễu', query: 'Khoa da liễu' },
          ],
        };
      }

      // Trim weak noisy tail when top hit is a strong exact product/molecule match
      const topScore = scored[0].score;
      let filteredScored = scored;
      if (topScore >= 400 && !parsed.topics.length && !parsed.brandMatch && !parsed.departments.length && !parsed.categoryMatch) {
        const threshold = Math.max(180, topScore * 0.45);
        filteredScored = scored.filter(entry => entry.score >= threshold);
      } else if (parsed.tokens.length >= 2 && !parsed.topics.length && topScore >= 260) {
        const threshold = Math.max(120, topScore * 0.4);
        filteredScored = scored.filter(entry => entry.score >= threshold);
      }

      const matchedProducts = filteredScored.map(e => e.item.product);
      state.lastParsed = parsed;
      state.lastResults = matchedProducts;
      state.shownCount = Math.min(MAX_RESULTS_PER_PAGE, matchedProducts.length);
      state.lastSingleProduct = matchedProducts.length === 1 ? matchedProducts[0] : null;

      // Single strong match or specific product attribute/price question
      const isSingleFocus =
        matchedProducts.length === 1 ||
        ((attributeAsk || isPriceAsk) && filteredScored[0].score >= 300 && (filteredScored.length === 1 || filteredScored[0].score >= filteredScored[1].score + 100));

      if (isSingleFocus) {
        const focusProduct = matchedProducts[0];
        state.lastSingleProduct = focusProduct;
        state.shownCount = 1;
        const reply = formatSingleProductReply(focusProduct, { attributeAsk, isPriceAsk, isPregnancy });
        if (matchedProducts.length > 1) {
          reply.totalMatches = matchedProducts.length;
          reply.remainingCount = matchedProducts.length - 1;
          reply.suggestions.unshift({ label: `Xem thêm ${matchedProducts.length - 1} SP liên quan`, query: 'Xem thêm' });
        }
        return reply;
      }

      const page = matchedProducts.slice(0, MAX_RESULTS_PER_PAGE);
      const remaining = Math.max(0, matchedProducts.length - page.length);
      const inStockCount = matchedProducts.filter(p => p.availability === 'in_stock').length;

      const summaryBits = [];
      if (parsed.topics.length) summaryBits.push(parsed.topics.map(t => t.rule.label).join(' / '));
      if (parsed.departments.length) summaryBits.push(`Khoa ${parsed.departments.map(d => d.label).join(', ')}`);
      if (parsed.categoryMatch) summaryBits.push(parsed.categoryMatch.label);
      if (parsed.brandMatch) summaryBits.push(`hãng ${parsed.brandMatch.displayBrand}`);
      if (parsed.warehouseFilter === 'dn') summaryBits.push('Kho Đà Nẵng');
      else if (parsed.warehouseFilter === 'bd') summaryBits.push('Kho BD');
      else if (parsed.warehouseFilter === 'both') summaryBits.push('cả 2 kho');
      if (parsed.availabilityFilter === 'in_stock') summaryBits.push('còn hàng');
      else if (parsed.availabilityFilter === 'out_of_stock') summaryBits.push('tạm hết hàng');

      const contextDesc = summaryBits.length ? summaryBits.join(' · ') : `"${text}"`;

      let intro = `Tìm thấy ${matchedProducts.length} sản phẩm phù hợp (${contextDesc})`;
      if (!parsed.availabilityFilter && inStockCount < matchedProducts.length) {
        intro += `, trong đó ${inStockCount} sản phẩm đang còn hàng`;
      }
      intro += `. Dưới đây là ${page.length} gợi ý nổi bật nhất:`;
      if (isPriceAsk) {
        intro += ' (Đăng nhập tài khoản để xem giá bán trực tiếp trên từng thẻ).';
      }

      return {
        intent: 'product_list',
        message: intro,
        notice: buildNotices(page, { isPregnancy, isPaediatric: parsed.isPaediatricQuery }),
        products: page,
        totalMatches: matchedProducts.length,
        remainingCount: remaining,
        appliedFilter: buildAppliedFilter(parsed),
        showZaloCta: inStockCount === 0,
        suggestions: buildFollowUpSuggestions(state, parsed),
      };
    }

    function formatSingleProductReply(p, { attributeAsk, isPriceAsk, isPregnancy }) {
      const out = p.availability === 'out_of_stock';
      const stockDesc = out
        ? 'hiện đang tạm hết hàng (bạn có thể nhắn Zalo OA để hỏi thời gian có hàng lại)'
        : (p.warehouses
          ? `đang còn hàng (${[
              p.warehouses.dn === 'in_stock' ? 'Kho Đà Nẵng' : '',
              p.warehouses.bd === 'in_stock' ? 'Kho BD' : '',
            ].filter(Boolean).join(' & ') || 'liên hệ kho'})`
          : 'đang còn hàng');

      let msg = '';
      if (attributeAsk === 'active') {
        msg = `${p.name} có hoạt chất/thành phần: ${p.active || 'Đang cập nhật'}.`;
      } else if (attributeAsk === 'indication') {
        msg = `Chỉ định/công dụng của ${p.name} theo danh mục: ${p.indication || 'Đang cập nhật'}`;
      } else if (attributeAsk === 'availability') {
        msg = `${p.name} ${stockDesc}.`;
      } else if (attributeAsk === 'spec') {
        msg = `${p.name} — quy cách: ${p.spec || 'Xem theo tên đóng gói sản phẩm'}, hãng ${p.brand || 'Đang cập nhật'}.`;
      } else if (isPriceAsk) {
        msg = `Thông tin ${p.name} (${p.category || 'Sản phẩm'}) — ${stockDesc}. Giá bán hiển thị trực tiếp trên thẻ khi bạn đã đăng nhập tài khoản; nếu chưa đăng nhập, vui lòng bấm "Đăng nhập để xem giá" hoặc liên hệ Zalo OA.`;
      } else {
        msg = `Thông tin sản phẩm ${p.name} (${p.brand || 'Đang cập nhật'} · ${p.category || 'Danh mục'}) — ${stockDesc}. Bấm "Xem chi tiết" trên thẻ để xem đầy đủ thông tin hoặc đặt hàng.`;
      }

      const suggestions = [];
      if (attributeAsk !== 'active' && p.active && p.active !== 'Đang cập nhật') {
        suggestions.push({ label: 'Xem hoạt chất', query: 'Hoạt chất là gì?' });
      }
      if (attributeAsk !== 'indication' && p.indication && p.indication !== 'Đang cập nhật') {
        suggestions.push({ label: 'Xem chỉ định', query: 'Chỉ định gì?' });
      }
      if (p.brand) {
        suggestions.push({ label: `Thêm SP hãng ${p.brand}`, query: `Sản phẩm hãng ${p.brand}` });
      }

      return {
        intent: 'product_detail',
        message: msg,
        notice: buildNotices([p], { isPregnancy, isPaediatric: false }),
        products: [p],
        totalMatches: 1,
        remainingCount: 0,
        appliedFilter: { query: p.name.split('(')[0].trim() },
        showZaloCta: out,
        suggestions: suggestions.slice(0, 3),
      };
    }

    return {
      getWelcome,
      answer,
      reset,
    };
  }

  window.ANTIN_CHATBOT_ENGINE = {
    createSession,
    normalizeText,
    stripAccents,
    buildIndex,
  };
})();
