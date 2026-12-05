import { useTranslation } from "@/i18n";

/** The product categories every install starts with, in the order lists show them. */
export const BUILTIN_CATEGORIES = ["service", "goods", "subscription", "other"];

/** Category names with the built-in ones first, in their usual order, then the rest as given. */
export function builtinCategoriesFirst(names: string[]): string[] {
  return [
    ...BUILTIN_CATEGORIES.filter((name) => names.includes(name)),
    ...names.filter((name) => !BUILTIN_CATEGORIES.includes(name)),
  ];
}

/**
 * Names a product category. The built-in ones (stored as keys such as
 * `service`) have a translated label; a category someone added or renamed
 * shows as it was named.
 */
export function useCategoryLabel(): (name: string) => string {
  const { t } = useTranslation();
  return (name) => (BUILTIN_CATEGORIES.includes(name) ? t(`products.tab_${name}`) : name);
}
