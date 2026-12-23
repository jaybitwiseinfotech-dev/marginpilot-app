/* eslint-disable react/prop-types */
import { useEffect, useState } from "react";
import { Box, InlineStack, Pagination, Text } from "@shopify/polaris";

const PAGE_SIZE = 6;

export function usePagination(items = [], pageSize = PAGE_SIZE) {
  const [page, setPage] = useState(1);
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const currentPage = Math.min(page, totalPages);
  const startIndex = (currentPage - 1) * pageSize;

  useEffect(() => {
    setPage(1);
  }, [items]);

  return {
    page: currentPage,
    setPage,
    totalPages,
    totalItems,
    paginatedItems: items.slice(startIndex, startIndex + pageSize),
  };
}

export default function ListPagination({ page, totalPages, totalItems, onPageChange, pageSize = PAGE_SIZE }) {
  if (totalPages <= 1) return null;

  const firstItem = (page - 1) * pageSize + 1;
  const lastItem = Math.min(page * pageSize, totalItems);

  return (
    <Box padding="300">
      <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
        <Text as="span" variant="bodySm" tone="subdued">
          Showing {firstItem}-{lastItem} of {totalItems}
        </Text>
        <Pagination
          hasPrevious={page > 1}
          onPrevious={() => onPageChange(page - 1)}
          hasNext={page < totalPages}
          onNext={() => onPageChange(page + 1)}
          accessibilityLabels={{ previous: "Previous page", next: "Next page" }}
        />
      </InlineStack>
    </Box>
  );
}