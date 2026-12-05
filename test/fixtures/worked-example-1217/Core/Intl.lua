local name = UnitSpellTargetName('target')
local upper = C_Intl.ToUpper(name)
local cmp = C_Intl.CompareStrings(name, 'Boss')
