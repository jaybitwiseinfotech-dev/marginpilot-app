/* eslint-disable react/prop-types */
import { TextField } from "@shopify/polaris";

export const MAX_DOLLAR_VALUE = 100000;
const DOLLAR_INPUT_REGEX = /^\d*(\.\d{0,4})?$/;

/**
 * Polaris TextField for dollar/currency inputs.
 * Restricts input to non-negative numeric values up to max (default 100000)
 * with at most 4 decimal places, rejecting alphabet characters, +, -, and values above max.
 */
export default function DollarField({
  value,
  onChange,
  min = 0,
  max = MAX_DOLLAR_VALUE,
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
    if (!DOLLAR_INPUT_REGEX.test(val)) return;
    const num = Number(val);
    if (Number.isNaN(num)) return;
    if (min !== undefined && num < min) return;
    if (max !== undefined && num > max) return;
    onChange(val);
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
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div onKeyDown={handleKeyDown}>
      <TextField
        type="text"
        inputMode="decimal"
        autoComplete="off"
        {...props}
        value={stringValue}
        onChange={handleChange}
      />
    </div>
  );
}
