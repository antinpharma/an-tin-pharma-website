// Reviewed 2026-10-24; primary sources: docs/product-filter-review.md.
// Use primary purpose and exact reviewed IDs, never keywords, pregnancy warnings
// or every possible indication of a systemic antibiotic.
(() => {
  const departments = [
    {
      id: 'paediatrics', label: 'Nhi', groups: ['baby-care'],
      // Dedicated child-care products and verified paediatric formulations.
      // Not everything with an adolescent dose. Age/weight limits still apply.
      productIds: '2683 4102 6268 7091 10554 10771 12144 12567 13762 54443 59485 59486 80945 84166 84168 88828 88829 9165 93679 102943 113280 113281 1270457 167518 167522 229802 229806 68684 899054 516455 1203336 2016446 94627 90100 157973 170938',
    },
    {
      id: 'obgyn', label: 'Sản phụ khoa', groups: ['gynaecology', 'tests', 'intimate-care'],
      // Menstrual pain/support and the specific prenatal supplement.
      // This does not approve use of other products during pregnancy.
      productIds: '3513 3916 62586 86943 76928 2008',
    },
    {
      id: 'ent', label: 'Tai mũi họng', groups: ['ent-local', 'respiratory', 'support-respiratory', 'nasal-care', 'allergy'],
      productIds: '',
    },
    {
      id: 'respiratory', label: 'Hô hấp', groups: ['respiratory', 'support-respiratory', 'asthma'], productIds: '',
    },
    {
      id: 'dermatology', label: 'Da liễu',
      groups: ['skin', 'acne-medicines', 'antifungal-skin', 'scar-device', 'face-cleanser', 'moisturiser', 'acne-scar', 'sun-care', 'body-hair', 'baby-care'],
      // Reviewed urticaria antihistamines; no automatic systemic antibiotics.
      productIds: '5349 8375 10369 11602 13759 15191 15887 15896 69856 70499 57579 77294 368117 138701',
    },
    {
      id: 'musculoskeletal', label: 'Cơ xương khớp', groups: ['joints', 'support-joints', 'topical-pain'],
      productIds: '1113 2315 1391 2522 3513 3916 4131 7127 7410 8539 11757 13761 13768 15675 16245 62586 68505 72195 93759 212610 2014877',
    },
    {
      id: 'neurology', label: 'Thần kinh', groups: ['nerves', 'support-nerves', 'dizziness'],
      productIds: '1125 1126 14073 1824 15084',
    },
    {
      id: 'psychiatry', label: 'Tâm thần', groups: ['psychiatry'], productIds: '',
    },
    {
      id: 'ophthalmology', label: 'Mắt', groups: ['eyes', 'eye-care'],
      productIds: '',
    },
    {
      id: 'cardiology', label: 'Tim mạch', groups: ['cardio', 'lipids', 'veins', 'antithrombotic', 'support-cardio'], productIds: '',
    },
    {
      id: 'gastroenterology', label: 'Tiêu hóa, gan mật',
      groups: ['digestive', 'intestinal', 'motility', 'probiotic-medicines', 'haemorrhoids', 'liver', 'support-liver', 'support-digestive'], productIds: '',
    },
    {
      id: 'endocrinology', label: 'Nội tiết, đái tháo đường', groups: ['diabetes'], productIds: '',
    },
    {
      id: 'urology', label: 'Tiết niệu, Nam khoa', groups: ['urinary', 'hormones', 'sexual-health'], productIds: '2342 106596',
    },
    {
      id: 'dentistry', label: 'Răng hàm mặt', groups: ['dental', 'oral-care', 'oral-devices'], productIds: '',
    },
    {
      id: 'infectious', label: 'Truyền nhiễm', groups: ['antimicrobial', 'antiviral', 'antiparasitic'], productIds: '',
    },
    {
      id: 'nutrition', label: 'Dinh dưỡng, vi chất',
      groups: ['med-vitamins', 'supp-vitamins', 'support-blood', 'support-immunity'],
      productIds: '1895 10704 70088 220989 10554 86215 102483 2002702 2010131 2012666',
    },
    {
      id: 'internal', label: 'Nội tổng quát',
      groups: ['pain', 'anti-oedema', 'corticosteroids', 'blood', 'med-vitamins', 'supp-vitamins'],
      productIds: '',
    },
  ];
  const definitions = departments.map(department => ({...department,
    productIds: department.productIds ? department.productIds.split(' ') : [],
  }));
  const deptById = new Map(definitions.map(department => [department.id, department]));
  const explicitDeptsByProductId = new Map();
  const groupToDepts = new Map();
  for (const department of definitions) {
    for (const groupId of department.groups) {
      let list = groupToDepts.get(groupId);
      if (!list) { list = []; groupToDepts.set(groupId, list); }
      list.push(department);
    }
    for (const id of department.productIds) {
      let list = explicitDeptsByProductId.get(id);
      if (!list) { list = []; explicitDeptsByProductId.set(id, list); }
      list.push(department);
    }
  }
  const cache = new WeakMap();
  function resolveEntry(product) {
    if (product && typeof product === 'object') {
      const hit = cache.get(product);
      if (hit) return hit;
    }
    const group = window.ANTIN_GROUPS.groupFor(product).id;
    const fromGroup = groupToDepts.get(group);
    const fromExplicit = explicitDeptsByProductId.get(String(product.productId));
    const customDepts = Array.isArray(product?.departments) && product.departments.length ? product.departments : null;
    let list;
    let idSet;
    if (!fromExplicit && !customDepts) {
      list = fromGroup || [];
      idSet = null;
    } else {
      idSet = new Set();
      list = [];
      if (fromGroup) {
        for (const dept of fromGroup) {
          idSet.add(dept.id);
          list.push(dept);
        }
      }
      if (fromExplicit) {
        for (const dept of fromExplicit) {
          if (!idSet.has(dept.id)) { idSet.add(dept.id); list.push(dept); }
        }
      }
      if (customDepts) {
        for (const id of customDepts) {
          const dept = deptById.get(id);
          if (dept && !idSet.has(dept.id)) { idSet.add(dept.id); list.push(dept); }
        }
      }
    }
    const entry = {list, idSet};
    if (product && typeof product === 'object') cache.set(product, entry);
    return entry;
  }
  const groupDeptIdSets = new Map();
  for (const [groupId, list] of groupToDepts) {
    groupDeptIdSets.set(groupId, new Set(list.map(d => d.id)));
  }
  function departmentsFor(product) {
    return resolveEntry(product).list;
  }
  function matches(product, selected = 'all') {
    if (selected === 'all') return true;
    const entry = resolveEntry(product);
    if (entry.idSet) return entry.idSet.has(selected);
    const group = window.ANTIN_GROUPS.groupFor(product).id;
    return groupDeptIdSets.get(group)?.has(selected) || false;
  }
  function labelFor(id) {
    return deptById.get(id)?.label || 'Tất cả khoa';
  }
  // Facet counts include the other active facet, so each option's count equals
  // the result of selecting it, including zero. Search/category are applied first.
  function facetCounts(products, selectedGroup = 'all', selectedDepartment = 'all') {
    const groupCounts = {all: 0}, departmentCounts = {all: 0};
    for (const product of products) {
      const group = window.ANTIN_GROUPS.groupFor(product);
      const entry = resolveEntry(product);
      const deptMatch = selectedDepartment === 'all'
        || (entry.idSet ? entry.idSet.has(selectedDepartment) : (groupDeptIdSets.get(group.id)?.has(selectedDepartment) || false));
      if (deptMatch) {
        groupCounts.all++;
        groupCounts[group.id] = (groupCounts[group.id] || 0) + 1;
        if (group.parent) groupCounts[group.parent] = (groupCounts[group.parent] || 0) + 1;
      }
      if (selectedGroup === 'all' || group.id === selectedGroup || group.parent === selectedGroup) {
        departmentCounts.all++;
        for (const department of entry.list) {
          departmentCounts[department.id] = (departmentCounts[department.id] || 0) + 1;
        }
      }
    }
    return {groupCounts, departmentCounts};
  }
  window.ANTIN_DEPARTMENTS = {definitions, departmentsFor, matches, facetCounts, labelFor};
})();
