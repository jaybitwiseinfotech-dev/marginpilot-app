// eslint-disable react/prop-types 
import { useState } from "react";
import { Box, TextField } from "@shopify/polaris";

const PERCENT_INPUT_REGEX = /^\d*(\.\d*)?$/;

const formatPercent = (decimalVal) => {
  if (decimalVal === "" || decimalVal === null || decimalVal === undefined) return "";
  const num = Number(decimalVal);
  if (Number.isNaN(num)) return "";
  return String(Number((num * 100).toFixed(4)));
};

/**
 * Polaris TextField that lets the user enter a direct percentage (e.g. 2.9 for 2.9%, 5 for 5%)
 * while storing and emitting the underlying decimal rate (e.g. "0.029", "0.05").
 */
// eslint-disable-next-line no-unused-vars
export default function PercentageRateField({ value, onChange, step: _step = 0.1, min = 0, max = 100, ...props }) {
  const [displayValue, setDisplayValue] = useState(() => formatPercent(value));
  const [prevValue, setPrevValue] = useState(value);

  if (value !== prevValue) {
    setPrevValue(value);
    const incomingNum = Number(value);
    const currentDecimalNum = Number(displayValue) / 100;

    if (value === "" || value === null || value === undefined) {
      if (displayValue !== "") setDisplayValue("");
    } else if (
      Number.isNaN(currentDecimalNum) ||
      displayValue === "" ||
      Math.abs(incomingNum - currentDecimalNum) > 1e-7
    ) {
      setDisplayValue(formatPercent(value));
    }
  }

  const handleChange = (val) => {
    if (val === "") {
      setDisplayValue("");
      onChange("");
      return;
    }
    const normalized = val.replace(/^0+(?=\d)/, "");
    if (!PERCENT_INPUT_REGEX.test(normalized)) return;
    const num = Number(normalized);
    if (Number.isNaN(num)) return;
    if (min !== undefined && num < min) return;
    if (max !== undefined && num > max) return;
    setDisplayValue(normalized);
    onChange(String(Number((num / 100).toFixed(6))));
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
        suffix="%"
        autoComplete="off"
        {...props}
        value={displayValue}
        onChange={handleChange}
      />
    </Box>
  );
}
