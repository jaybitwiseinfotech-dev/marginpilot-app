/* eslint-disable react/prop-types */
import { Box, TextField } from "@shopify/polaris";

const PERCENT_INPUT_REGEX = /^\d*(\.\d*)?$/;

/**
 * Polaris TextField for direct percentage inputs (e.g. 15 for 15%).
 * Restricts input to non-negative numeric values between min and max (default 0..100),
 * rejecting alphabet characters, +, -, and values outside bounds.
 */
export default function PercentageField({
  value,
  onChange,
  min = 0,
  max = 100,
  // eslint-disable-next-line no-unused-vars
  step: _step,
  ...props
}) {
  const stringValue = value === null || value === undefined ? "" : String(value);

  const handleChange = (val) => {
    if (val === "") {
      onChange("");
      return;
    }
    const normalized = val.replace(/^0+(?=\d)/, "");
    if (!PERCENT_INPUT_REGEX.test(normalized)) return;
    const num = Number(normalized);
    if (Number.isNaN(num)) return;
    if (min !== undefined && num < min) return;
    if (max !== undefined && num > max) return;
    onChange(normalized);
  };

  const handleKeyDown = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (["e", "E", "+", "-"].includes(e.key)) {
      e.preventDefault();
      return;
    }
    if (e.key.length === 1 && !/[\d.]/.test(e.key)) {
      e.preventDefault();
    }
  };

  return (
    <Box onKeyDown={handleKeyDown}>
      <TextField
        type="text"
        inputMode="decimal"
        autoComplete="off"
        {...props}
        value={stringValue}
        onChange={handleChange}
      />
    </Box>
  );
}
