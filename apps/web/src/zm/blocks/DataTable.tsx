import type { TableBlock } from "@t3tools/zm-client/deskBlocks";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";

import { formatNumber } from "./format";

/** Up to eight columns and fifty rows; a number's column reads right-aligned. */
export function DataTable(props: { block: TableBlock }) {
  const { columns, rows } = props.block;
  const numeric = columns.map((_, index) => rows.some((row) => typeof row[index] === "number"));
  return (
    <Table>
      <TableHeader>
        <TableRow>
          {columns.map((column, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- two columns may share a title
            <TableHead key={index} className={numeric[index] ? "text-right" : undefined}>
              {column}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row, rowIndex) => (
          // oxlint-disable-next-line react/no-array-index-key -- rows have no id; the list is replaced whole
          <TableRow key={rowIndex}>
            {row.map((cell, index) => (
              <TableCell
                // oxlint-disable-next-line react/no-array-index-key -- a cell is its column
                key={index}
                className={numeric[index] ? "text-right" : undefined}
              >
                {typeof cell === "number" ? formatNumber(cell) : cell}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
