import '@testing-library/jest-dom/vitest'
import { configure } from '@testing-library/react'

// findBy*/waitFor default to 1 s; a busy CI runner running the whole suite in parallel can exceed that for a screen that is
// otherwise instant (seen as a flaky onboarding test). Assertions that must fail still fail, just after 5 s.
configure({ asyncUtilTimeout: 5000 })
